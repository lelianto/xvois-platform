import { createHash } from "node:crypto";
import { XvoisError } from "@xvois/shared";
import type { Store } from "@xvois/store";
import { AGENT_SCOPES, type AgentActor, type AgentScope, type AgentTokenReader, type AuditLog, type HumanActor } from "../contract.js";
import { authorize } from "../policy.js";
import { showable } from "./clients.js";
import { OAuthError } from "./errors.js";
import {
  agentClientId,
  type Credential,
  type CredentialKind,
  formatCredential,
  grantOfAgent,
  hashOf,
  isGrantId,
  newGrantId,
  parseCredential,
  randomSecret,
  sameHash,
} from "./secrets.js";

export const CODE_MS = 60_000;
export const ACCESS_TOKEN_MS = 15 * 60_000;
export const GRANT_MS = 90 * 24 * 3_600_000;
/** How long the refresh token before the current one still counts as a retry. See `Delegation.refresh`. */
export const REFRESH_RETRY_MS = 30_000;
const MAX_REFRESH_LINES = 3;
/** Access tokens of one grant that are valid at the same time. */
export const MAX_ACTIVE_TOKENS = 50;
export const MAX_GRANTS_PER_ACCOUNT = 50;
const MAX_DOMAINS = 100;

/** The same refusal of one grant is recorded once in this time, so nobody can flood the activity list of a person. */
const REFUSAL_PAUSE_MS = 60_000;
const MAX_REMEMBERED_REFUSALS = 1_000;

const GRANTS = "agent_grants";

type GrantKind = "assistant" | "agent";

/**
 * Everything about one grant is one document, so a check needs one read, and deleting it ends the code, every token and
 * the secret at the same moment. Every secret is stored as a hash.
 */
type StoredGrant = {
  accountId: string;
  clientId: string;
  clientName: string;
  kind: GrantKind;
  scopes: AgentScope[];
  domains: "all" | string[];
  resources: string[];
  createdAt: string;
  expiresAt: number;
  /** The person approved, but the client did not fetch its tokens yet. */
  pending?: boolean;
  lastUsedAt?: string;
  code?: { hash: string; challenge: string; redirectUri: string; expiresAt: number; used: boolean };
  /** `lines` are the current tokens. There is more than one only after a retry. */
  refresh?: { family: string; lines: string[]; previous?: { hash: string; until: number } };
  secret?: string;
  access: Array<{ hash: string; resource: string; scopes: AgentScope[]; expiresAt: number }>;
};

export interface GrantView {
  id: string;
  client: { id: string; name: string; kind: GrantKind };
  scopes: AgentScope[];
  domains: "all" | string[];
  createdAt: string;
  expiresAt: string;
  /** When the client last got a token, which it needs every 15 minutes. */
  lastUsedAt?: string;
}

export interface TokenAnswer {
  accessToken: string;
  /** Seconds. */
  expiresIn: number;
  scopes: AgentScope[];
  refreshToken?: string;
}

interface Rights {
  scopes: readonly AgentScope[];
  domains: "all" | readonly string[];
}

export interface Approval extends Rights {
  client: { id: string; name: string; refresh: boolean };
  /** Already compared with the document of the client. */
  redirectUri: string;
  /** PKCE with S256. */
  challenge: string;
  resource: string;
}

/** Who asks at the token endpoint. A registered agent sends its secret; an assistant has none. */
export interface ClientProof {
  clientId: string;
  clientSecret?: string;
}

interface TokenRequest extends ClientProof {
  resource?: string;
  scopes?: readonly string[];
}

export interface DelegationOptions {
  store: Store;
  audit: AuditLog;
  /** The addresses that tokens can be made for. */
  resources: readonly string[];
  now?: () => number;
}

type EndReason = "CODE_REUSED" | "REFRESH_TOKEN_REUSED" | "ENDED_BY_CLIENT";
/** What a transaction decided. The error is thrown after the commit, because throwing inside would undo the writes. */
type Outcome<T> = { value: T } | { error: Error; ended?: { reason: EndReason; grant: StoredGrant } };

const badGrant = (message = "This code or token is not valid any more. Ask the person to connect again.") =>
  new OAuthError("invalid_grant", message);
const badTarget = () => new OAuthError("invalid_target", "Name the resource that this access is for, exactly as in its metadata.");
const invalid = (message: string) => new XvoisError("VALIDATION_FAILED", message);
const noGrant = () => new XvoisError("NOT_FOUND", "There is no such access. It may have ended already.");

/** What people allowed agents to do: grants, and the codes, tokens and secrets that belong to them. */
export class Delegation implements AgentTokenReader {
  private readonly now: () => number;
  private readonly refusals = new Map<string, number>();

  constructor(private readonly options: DelegationOptions) {
    this.now = options.now ?? Date.now;
  }

  /** A person says yes to an assistant. The code goes back to it through the browser. */
  async approve(actor: HumanActor, input: Approval): Promise<{ code: string; grantId: string }> {
    this.requirePerson(actor);
    const rights = checkRights(input);
    if (!this.options.resources.includes(input.resource)) throw invalid("Unknown resource.");
    if (!/^[A-Za-z0-9_-]{43}$/.test(input.challenge)) throw invalid("The code challenge is not valid.");
    await this.requireRoom(actor.accountId);
    const grantId = newGrantId();
    const secret = randomSecret();
    const now = this.now();
    const grant: StoredGrant = {
      accountId: actor.accountId,
      clientId: input.client.id,
      clientName: input.client.name,
      kind: "assistant",
      ...rights,
      resources: [input.resource],
      createdAt: new Date(now).toISOString(),
      expiresAt: now + CODE_MS,
      pending: true,
      code: { hash: hashOf(secret), challenge: input.challenge, redirectUri: input.redirectUri, expiresAt: now + CODE_MS, used: false },
      ...(input.client.refresh ? { refresh: { family: "", lines: [] } } : {}),
      access: [],
    };
    await this.options.store.transaction(async (tx) => tx.set(GRANTS, grantId, grant));
    await this.options.audit.record({ actor, action: "grant.created", target: grantId, result: "ok", detail: input.client.id });
    return { code: formatCredential("xvc", grantId, secret), grantId };
  }

  /** A person adds an agent that runs on its own. The secret is returned here and never again. */
  async registerAgent(
    actor: HumanActor,
    input: Rights & { name: string },
  ): Promise<{ grant: GrantView; clientId: string; clientSecret: string }> {
    this.requirePerson(actor);
    const rights = checkRights(input);
    const name = showable(input.name);
    if (!name) throw invalid("Give the agent a name.");
    await this.requireRoom(actor.accountId);
    const grantId = newGrantId();
    const clientId = agentClientId(grantId);
    const clientSecret = newAgentSecret();
    const now = this.now();
    const grant: StoredGrant = {
      accountId: actor.accountId,
      clientId,
      clientName: name,
      kind: "agent",
      ...rights,
      resources: [...this.options.resources],
      createdAt: new Date(now).toISOString(),
      expiresAt: now + GRANT_MS,
      secret: hashOf(clientSecret),
      access: [],
    };
    await this.options.store.transaction(async (tx) => tx.set(GRANTS, grantId, grant));
    await this.options.audit.record({ actor, action: "grant.created", target: grantId, result: "ok", detail: clientId });
    return { grant: view(grantId, grant), clientId, clientSecret };
  }

  /** The old secret and every token made with it stop at once, because a new secret often means that the old one leaked. */
  async rotateSecret(actor: HumanActor, grantId: string): Promise<string> {
    this.requirePerson(actor);
    const clientSecret = newAgentSecret();
    await this.change(grantId, async (grant) => {
      if (grant?.accountId !== actor.accountId || grant.kind !== "agent") return { error: noGrant() };
      return { value: undefined, next: { ...grant, secret: hashOf(clientSecret), access: [] } };
    });
    await this.options.audit.record({ actor, action: "grant.rotated", target: grantId, result: "ok" });
    return clientSecret;
  }

  async list(accountId: string): Promise<GrantView[]> {
    const grants = await this.active(accountId);
    return grants
      .filter(({ data }) => !data.pending)
      .map(({ id, data }) => view(id, data))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  /** Needs no fresh sign-in, because taking a right away must be easy. */
  async revoke(actor: HumanActor, grantId: string): Promise<void> {
    if (actor.kind !== "human") throw new XvoisError("FORBIDDEN", "Only a person can do this.");
    await this.change(grantId, async (grant) =>
      grant?.accountId === actor.accountId ? { value: undefined, next: null } : { error: noGrant() },
    );
    await this.options.audit.record({ actor, action: "grant.revoked", target: grantId, result: "ok" });
  }

  /**
   * Ends every grant of an account and returns how many there were, for deleting the account. End its sessions first, so
   * that no new grant can appear in between.
   */
  async revokeAll(accountId: string): Promise<number> {
    let count = 0;
    for (;;) {
      const found = await this.options.store.list<StoredGrant>(GRANTS, { where: { field: "accountId", value: accountId }, limit: 100 });
      if (found.length === 0) return count;
      await this.options.store.transaction(async (tx) => {
        for (const { id } of found) tx.delete(GRANTS, id);
      });
      count += found.length;
    }
  }

  /** For the daily job. Returns how many grants were removed. */
  async removeExpired(): Promise<number> {
    let count = 0;
    let after: string | undefined;
    for (;;) {
      const page = await this.options.store.list<StoredGrant>(GRANTS, { limit: 500, ...(after ? { after } : {}) });
      for (const { id, data } of page) {
        if (data.expiresAt > this.now()) continue;
        count += await this.options.store.transaction(async (tx) => {
          const grant = await tx.get<StoredGrant>(GRANTS, id);
          if (!grant || grant.expiresAt > this.now()) return 0;
          tx.delete(GRANTS, id);
          return 1;
        });
      }
      after = page.at(-1)?.id;
      if (page.length < 500) return count;
    }
  }

  /**
   * `authorization_code`. A code that is used a second time was stolen or leaked, so the whole grant ends. That happens
   * only when everything else is right too: a stranger who saw just the code cannot end the access of somebody else.
   */
  async exchangeCode(
    input: ClientProof & { code: string; verifier?: string; redirectUri?: string; resource?: string },
  ): Promise<TokenAnswer> {
    await this.requireAssistant(input);
    const { verifier } = input;
    if (!verifier || !/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) {
      throw new OAuthError("invalid_request", "Send the code_verifier of this request, 43 to 128 characters.");
    }
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const presented = expectCredential("xvc", input.code);
    return this.change(presented.grantId, async (grant, now) => {
      const code = grant?.code;
      if (!grant || !code || !sameHash(presented.secret, code.hash)) return { error: badGrant() };
      if (grant.clientId !== input.clientId) return { error: badGrant("This code belongs to another client.") };
      if (challenge !== code.challenge) return { error: badGrant("The code_verifier does not fit this code.") };
      // OAuth 2.1 leaves the address out here. A client that still sends it must send the same one.
      if (input.redirectUri !== undefined && input.redirectUri !== code.redirectUri) {
        return { error: badGrant("The redirect_uri is not the one of this code.") };
      }
      const [resource] = grant.resources;
      if (!resource || (input.resource !== undefined && input.resource !== resource)) return { error: badTarget() };
      if (code.used) return { error: badGrant(), ended: { reason: "CODE_REUSED", grant }, next: null };
      if (code.expiresAt <= now) return { error: badGrant() };
      const family = randomSecret();
      const { pending: _pending, refresh: wantsRefresh, ...rest } = grant;
      const active: StoredGrant = {
        ...rest,
        code: { ...code, used: true },
        // Without a refresh token the access ends with its only access token.
        expiresAt: now + (wantsRefresh ? GRANT_MS : ACCESS_TOKEN_MS),
        ...(wantsRefresh ? { refresh: { family: hashOf(family), lines: [] } } : {}),
      };
      return this.issue(presented.grantId, active, { resource, scopes: grant.scopes, now, ...(wantsRefresh ? { family } : {}) });
    });
  }

  /**
   * `refresh_token`. Every use gives a new token, and an old one ends the grant, because then two parties hold it.
   *
   * One case looks the same but is harmless: the answer got lost, or two parts of a client refresh at the same moment. So
   * for 30 seconds the token directly before the current one still works, at most twice. Each such retry gets its own new
   * token. As soon as one of them is used, the others count as old. A thief who uses this window gains nothing lasting: the
   * thief and the client then hold different tokens, and the second one to refresh ends the grant for both.
   */
  async refresh(input: TokenRequest & { token: string }): Promise<TokenAnswer> {
    await this.requireAssistant(input);
    const presented = expectCredential("xvr", input.token);
    const turn = presented.turn ?? "";
    return this.change(presented.grantId, async (grant, now) => {
      const state = grant?.refresh;
      if (!grant || !state || grant.expiresAt <= now || !sameHash(presented.secret, state.family)) return { error: badGrant() };
      if (grant.clientId !== input.clientId) return { error: badGrant("This token belongs to another client.") };
      const [resource] = grant.resources;
      const current = state.lines.some((line) => sameHash(turn, line));
      const { previous } = state;
      const retry =
        previous !== undefined && previous.until > now && sameHash(turn, previous.hash) && state.lines.length < MAX_REFRESH_LINES;
      if (!current && !retry) return { error: badGrant(), ended: { reason: "REFRESH_TOKEN_REUSED", grant }, next: null };
      if (!resource || (input.resource !== undefined && input.resource !== resource)) return { error: badTarget() };
      const scopes = narrow(grant, input.scopes);
      if (!scopes) return { error: moreThanGranted() };
      const refresh = retry ? state : { family: state.family, lines: [], previous: { hash: hashOf(turn), until: now + REFRESH_RETRY_MS } };
      return this.issue(presented.grantId, { ...grant, refresh }, { resource, scopes, now, family: presented.secret });
    });
  }

  /** `client_credentials`, for agents that a person registered. */
  async clientCredentials(input: TokenRequest): Promise<TokenAnswer> {
    await this.authenticate(input);
    const grantId = grantOfAgent(input.clientId);
    if (!grantId) throw new OAuthError("unauthorized_client", "Only an agent that a person registered can use client credentials.");
    return this.change(grantId, async (grant, now) => {
      if (!grant || !this.knows(grant, input, now)) return { error: badClient() };
      if (!input.resource || !grant.resources.includes(input.resource)) return { error: badTarget() };
      const scopes = narrow(grant, input.scopes);
      if (!scopes) return { error: moreThanGranted() };
      return this.issue(grantId, grant, { resource: input.resource, scopes, now });
    });
  }

  /** RFC 7009. A refresh token, also an old one, ends the grant. An access token ends alone. */
  async revokeToken(input: ClientProof & { token: string }): Promise<void> {
    await this.authenticate(input);
    const presented = parseCredential(input.token);
    if (!presented || presented.kind === "xvc") return;
    const ended = await this.change<StoredGrant | undefined>(presented.grantId, async (grant) => {
      const refresh = presented.kind === "xvr" && sameHash(presented.secret, grant?.refresh?.family);
      const access = presented.kind === "xva" && grant?.access.some(({ hash }) => sameHash(presented.secret, hash));
      if (!grant || (!refresh && !access)) return { value: undefined };
      if (grant.clientId !== input.clientId) return { error: badGrant("This token belongs to another client.") };
      if (refresh) return { value: grant, next: null };
      return { value: undefined, next: { ...grant, access: grant.access.filter(({ hash }) => !sameHash(presented.secret, hash)) } };
    });
    if (ended) await this.recordEnd(presented.grantId, { reason: "ENDED_BY_CLIENT", grant: ended });
  }

  async read(request: { headers: Headers }, resource: string): Promise<AgentActor> {
    const header = request.headers.get("authorization");
    if (!header) throw new XvoisError("UNAUTHENTICATED", "An access token is needed.", { problem: "TOKEN_MISSING" });
    const refused = new XvoisError("UNAUTHENTICATED", "The access token is not valid here. Get a new one.", { problem: "TOKEN_INVALID" });
    const presented = parseCredential(/^Bearer +(\S+)$/i.exec(header)?.[1] ?? "");
    if (presented?.kind !== "xva") throw refused;
    const now = this.now();
    const grant = await this.options.store.get<StoredGrant>(GRANTS, presented.grantId);
    const token = grant?.access.find(({ hash }) => sameHash(presented.secret, hash));
    if (!grant || !token || token.expiresAt <= now || grant.expiresAt <= now) throw refused;
    if (token.resource !== resource) {
      await this.recordRefusal(presented.grantId, grant, "WRONG_RESOURCE");
      throw refused;
    }
    return actorOf(presented.grantId, grant, token.scopes);
  }

  private requirePerson(actor: HumanActor): void {
    authorize(actor, "agents.authorize", { now: this.now() });
  }

  private async active(accountId: string): Promise<Array<{ id: string; data: StoredGrant }>> {
    const found = await this.options.store.list<StoredGrant>(GRANTS, { where: { field: "accountId", value: accountId }, limit: 500 });
    return found.filter(({ data }) => data.expiresAt > this.now());
  }

  private async requireRoom(accountId: string): Promise<void> {
    if ((await this.active(accountId)).length < MAX_GRANTS_PER_ACCOUNT) return;
    throw new XvoisError("RATE_LIMITED", `One account can connect ${MAX_GRANTS_PER_ACCOUNT} agents. Disconnect one that you do not use.`);
  }

  private knows(grant: StoredGrant, { clientSecret }: ClientProof, now: number): boolean {
    return grant.expiresAt > now && clientSecret !== undefined && sameHash(clientSecret, grant.secret);
  }

  /** An agent proves itself with its secret. An assistant is public, so a secret from it is an error (CIMD, section 5). */
  private async authenticate(proof: ClientProof): Promise<void> {
    if (URL.canParse(proof.clientId)) {
      if (proof.clientSecret !== undefined) throw badClient();
      return;
    }
    const grantId = grantOfAgent(proof.clientId);
    const grant = grantId && (await this.options.store.get<StoredGrant>(GRANTS, grantId));
    if (grantId && grant && !this.knows(grant, proof, this.now())) await this.recordRefusal(grantId, grant, "invalid_client");
    if (!grant || !this.knows(grant, proof, this.now())) throw badClient();
  }

  private async requireAssistant(proof: ClientProof): Promise<void> {
    await this.authenticate(proof);
    if (grantOfAgent(proof.clientId)) throw new OAuthError("unauthorized_client", "A registered agent uses client credentials.");
  }

  private issue(
    grantId: string,
    grant: StoredGrant,
    { resource, scopes, now, family }: { resource: string; scopes: AgentScope[]; now: number; family?: string },
  ): Outcome<TokenAnswer> & { next?: StoredGrant } {
    const access = grant.access.filter(({ expiresAt }) => expiresAt > now);
    if (access.length >= MAX_ACTIVE_TOKENS) {
      return { error: new XvoisError("RATE_LIMITED", "Too many tokens. Use one until it runs out.") };
    }
    const secret = randomSecret();
    const expiresAt = Math.min(now + ACCESS_TOKEN_MS, grant.expiresAt);
    const turn = randomSecret();
    const { refresh } = grant;
    const next: StoredGrant = {
      ...grant,
      lastUsedAt: new Date(now).toISOString(),
      access: [...access, { hash: hashOf(secret), resource, scopes, expiresAt }],
      ...(refresh && family ? { refresh: { ...refresh, lines: [...refresh.lines, hashOf(turn)] } } : {}),
    };
    const value: TokenAnswer = {
      accessToken: formatCredential("xva", grantId, secret),
      expiresIn: Math.floor((expiresAt - now) / 1_000),
      scopes,
      ...(refresh && family ? { refreshToken: formatCredential("xvr", grantId, family, turn) } : {}),
    };
    return { value, next };
  }

  /** Changes one grant. `next: null` deletes it, and without `next` nothing is written. */
  private async change<T>(
    grantId: string,
    work: (grant: StoredGrant | undefined, now: number) => Promise<Outcome<T> & { next?: StoredGrant | null }>,
  ): Promise<T> {
    if (!isGrantId(grantId)) throw noGrant();
    const outcome = await this.options.store.transaction(async (tx) => {
      const grant = await tx.get<StoredGrant>(GRANTS, grantId);
      const result = await work(grant, this.now());
      if (result.next === null) tx.delete(GRANTS, grantId);
      else if (result.next) tx.set(GRANTS, grantId, result.next);
      return { ...result, grant };
    });
    if ("value" in outcome) return outcome.value;
    if (outcome.ended) await this.recordEnd(grantId, outcome.ended);
    else if (outcome.grant && outcome.error instanceof OAuthError) await this.recordRefusal(grantId, outcome.grant, outcome.error.code);
    throw outcome.error;
  }

  private async recordRefusal(grantId: string, grant: StoredGrant, detail: string): Promise<void> {
    const key = `${grantId} ${detail}`;
    const now = this.now();
    if ((this.refusals.get(key) ?? Number.NEGATIVE_INFINITY) > now - REFUSAL_PAUSE_MS) return;
    if (this.refusals.size >= MAX_REMEMBERED_REFUSALS) this.refusals.clear();
    this.refusals.set(key, now);
    const actor = actorOf(grantId, grant, grant.scopes);
    await this.options.audit.record({ actor, action: "grant.token", target: grantId, result: "refused", detail });
  }

  private recordEnd(grantId: string, { reason, grant }: { reason: EndReason; grant: StoredGrant }): Promise<void> {
    const actor = actorOf(grantId, grant, grant.scopes);
    return this.options.audit.record({ actor, action: "grant.revoked", target: grantId, result: "ok", detail: reason });
  }
}

export const createDelegation = (options: DelegationOptions) => new Delegation(options);

const badClient = () => new OAuthError("invalid_client", "The client id or its secret is wrong, or its access has ended.");
const moreThanGranted = () => new OAuthError("invalid_scope", "The person did not allow this scope.");
const newAgentSecret = () => `xvs_${randomSecret()}`;

function expectCredential(kind: CredentialKind, value: string): Credential {
  const presented = parseCredential(value);
  if (presented?.kind !== kind) throw badGrant();
  return presented;
}

function checkRights({ scopes, domains }: Rights): { scopes: AgentScope[]; domains: "all" | string[] } {
  const wanted = AGENT_SCOPES.filter((scope) => scopes.includes(scope));
  if (wanted.length === 0 || scopes.some((scope) => !AGENT_SCOPES.includes(scope))) throw invalid("Choose what the agent may do.");
  if (domains === "all") return { scopes: wanted, domains };
  const sites = [...new Set(domains)];
  if (sites.length === 0 || sites.length > MAX_DOMAINS) throw invalid("Choose the sites that the agent may use.");
  return { scopes: wanted, domains: sites };
}

/** The scopes for one token. Undefined when more was asked than the person allowed. */
function narrow(grant: StoredGrant, asked: readonly string[] | undefined): AgentScope[] | undefined {
  if (asked === undefined) return grant.scopes;
  const known: readonly string[] = grant.scopes;
  if (asked.length === 0 || asked.some((scope) => !known.includes(scope))) return undefined;
  return grant.scopes.filter((scope) => asked.includes(scope));
}

const actorOf = (grantId: string, grant: StoredGrant, scopes: readonly AgentScope[]): AgentActor => ({
  kind: "agent",
  accountId: grant.accountId,
  clientId: grant.clientId,
  grantId,
  scopes,
  domains: grant.domains,
});

const view = (id: string, grant: StoredGrant): GrantView => ({
  id,
  client: { id: grant.clientId, name: grant.clientName, kind: grant.kind },
  scopes: grant.scopes,
  domains: grant.domains,
  createdAt: grant.createdAt,
  expiresAt: new Date(grant.expiresAt).toISOString(),
  ...(grant.lastUsedAt ? { lastUsedAt: grant.lastUsedAt } : {}),
});
