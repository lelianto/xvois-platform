import { createHash } from "node:crypto";
import {
  type Actor,
  type AuditLog,
  authorize,
  ClientDocuments,
  createAuditLog,
  createDelegation,
  agentResources,
  type CurrentSession,
  type Delegation,
  isAllowed,
} from "@xvois/identity";
import type { SiteDetails, SiteService, SiteState } from "@xvois/onboarding/contract";
import { type FetchLike, XvoisError } from "@xvois/shared";
import { MemoryStore } from "@xvois/store";
import { createApi } from "../../lib/server/api.js";
import { type AgentApi, createAgentApi } from "../../lib/server/agent-api.js";
import { createOauthHttp, type OauthHttp } from "../../lib/server/oauth-http.js";

export const ORIGIN = "https://xvois.com";
export const MCP = `${ORIGIN}/mcp`;
export const API = `${ORIGIN}/api/v1`;
export const CLIENT_ID = "https://assistant.example/client.json";
export const REDIRECT = "https://assistant.example/callback";
export const VERIFIER = "verifier-verifier-verifier-verifier-verifier";
export const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
export const PROOF_TOKEN = "proof-token-of-the-owner";
export const OWNER_EMAIL = "ana@shop.example";

interface FakeSite {
  accountId: string;
  state: SiteState;
  reads: number;
}

/** Keeps the rules of the `SiteService` contract, so a mistake in a route shows here as it would with the real one. */
export function createFakeSites(sites: Record<string, FakeSite>): SiteService & { calls: string[] } {
  const calls: string[] = [];
  const details = (domain: string, site: FakeSite): SiteDetails => ({
    domain,
    host: `www.${domain}`,
    name: `Shop ${domain}`,
    state: site.state,
    updatedAt: "2026-12-24T08:00:00.000Z",
    claim: {
      domain,
      host: `www.${domain}`,
      status: "verified",
      dns: { type: "TXT", name: `_xvois-challenge.${domain}`, shortName: "_xvois-challenge", value: PROOF_TOKEN },
      file: { url: `https://www.${domain}/proof.txt`, content: PROOF_TOKEN },
      tag: { page: `https://www.${domain}/`, line: `<meta name="xvois-domain-verification" content="${PROOF_TOKEN}">` },
    },
    ownership: { status: "verified", method: "dns-txt", verifiedAt: "2026-12-24T08:00:00.000Z" },
    pages: [{ url: `https://www.${domain}/`, title: "Home", excerpt: "Welcome", fingerprint: "f1", approved: true }],
    offers: [],
    statements: [{ kind: "fact", text: "Open on Sunday" }],
    toCheck: { prices: 0, pages: 0 },
    readAt: new Date(site.reads).toISOString(),
    automaticUpdates: true,
    links: { page: "p", a2a: "a", card: "c", keys: "k" },
    // A field that somebody adds later must not reach an agent by itself.
    ...{ ownerEmail: OWNER_EMAIL },
  });
  const find = (actor: Actor, action: Parameters<typeof authorize>[1], domain: string): FakeSite => {
    calls.push(`${action} ${domain}`);
    authorize(actor, action, { domain, now: actor.kind === "human" ? actor.authenticatedAt : undefined });
    const site = sites[domain];
    if (site?.accountId !== actor.accountId) throw new XvoisError("NOT_FOUND", "There is no such site.");
    return site;
  };
  const onlyPerson = (action: Parameters<typeof authorize>[1]) => async (actor: Actor, domain: string) =>
    details(domain, find(actor, action, domain));
  const unused = async (): Promise<never> => {
    throw new Error("Not used by agents.");
  };
  return {
    calls,
    preview: unused,
    getPreview: unused,
    askPreview: unused,
    create: unused,
    ask: unused,
    results: unused,
    setAutomaticUpdates: unused,
    verify: onlyPerson("sites.verify"),
    look: unused,
    approve: onlyPerson("sites.approve"),
    publish: onlyPerson("sites.publish"),
    remove: async (actor, domain) => void find(actor, "sites.remove", domain),
    async list(actor) {
      calls.push("sites.read");
      return Object.entries(sites)
        .filter(([domain, { accountId }]) => accountId === actor.accountId && isAllowed(actor, "sites.read", { domain }))
        .map(([domain, site]) => details(domain, site));
    },
    get: async (actor, domain) => details(domain, find(actor, "sites.read", domain)),
    async refresh(actor, domain) {
      const site = find(actor, "sites.refresh", domain);
      site.reads += 1;
      return details(domain, site);
    },
    async pause(actor, domain) {
      const site = find(actor, "sites.pause", domain);
      site.state = "paused";
      return details(domain, site);
    },
  };
}

export interface World {
  now: number;
  /** The person at the browser, or nobody. */
  session?: CurrentSession;
  document: Record<string, unknown>;
  fetched: string[];
  errors: unknown[];
  delegation: Delegation;
  audit: AuditLog;
  sites: ReturnType<typeof createFakeSites>;
  oauth: OauthHttp;
  agentApi: AgentApi;
}

export function createWorld(options: { perGrant?: number; perClient?: number } = {}): World {
  const world = { now: Date.parse("2026-12-24T08:00:00.000Z"), fetched: [] as string[], errors: [] as unknown[] } as World;
  const now = () => world.now;
  const onError = (error: unknown) => world.errors.push(error);
  const store = new MemoryStore();
  let entries = 0;
  world.audit = createAuditLog({ store, now: () => world.now + entries++ });
  world.session = signedInAs("ana", world.now);
  world.document = {
    client_id: CLIENT_ID,
    client_name: "Assistant",
    client_uri: "https://assistant.example",
    redirect_uris: [REDIRECT, "http://127.0.0.1/callback"],
    grant_types: ["authorization_code", "refresh_token"],
  };
  const fetchImpl: FetchLike = async (url) => {
    world.fetched.push(url);
    return {
      url,
      status: 200,
      headers: new Headers({ "content-type": "application/json", "cache-control": "no-store" }),
      text: async () => JSON.stringify(world.document),
    };
  };
  world.sites = createFakeSites({
    "shop.example": { accountId: "ana", state: "live", reads: 0 },
    "blog.example": { accountId: "ana", state: "live", reads: 0 },
    "other.example": { accountId: "budi", state: "live", reads: 0 },
  });
  world.delegation = createDelegation({ store, audit: world.audit, resources: agentResources(ORIGIN), now });
  world.oauth = createOauthHttp({
    publicUrl: ORIGIN,
    api: createApi({ publicUrl: ORIGIN, sessions: { read: async () => world.session }, now, onError, perClient: 1_000 }),
    clients: new ClientDocuments({
      publicUrl: ORIGIN,
      fetchImpl,
      resolver: async (host) => [host === "intranet.example" ? "10.0.0.7" : "93.184.215.14"],
      now,
    }),
    delegation: world.delegation,
    sites: world.sites,
    audit: world.audit,
    now,
    onError,
    perClient: options.perClient,
  });
  world.agentApi = createAgentApi({
    publicUrl: ORIGIN,
    tokens: world.delegation,
    sites: world.sites,
    audit: world.audit,
    now,
    onError,
    perGrant: options.perGrant,
    perClient: options.perClient,
  });
  return world;
}

export const signedInAs = (accountId: string, authenticatedAt: number): CurrentSession => ({
  account: { id: accountId, email: OWNER_EMAIL, createdAt: "2026-12-24T08:00:00.000Z" },
  actor: { kind: "human", accountId, sessionId: "s", authenticatedAt },
});

export const authorizeQuery = (changes: Record<string, string | undefined> = {}): string => {
  const fields: Record<string, string | undefined> = {
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT,
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    resource: MCP,
    scope: "sites:read sites:pause",
    state: "st&te",
    ...changes,
  };
  return new URLSearchParams(Object.entries(fields).filter((entry): entry is [string, string] => entry[1] !== undefined)).toString();
};

export const fromPage = (path: string, method = "GET", body?: unknown) =>
  new Request(`${ORIGIN}${path}`, {
    method,
    headers: { origin: ORIGIN, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

export const form = (path: string, fields: Record<string, string> | string, headers: Record<string, string> = {}) =>
  new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: typeof fields === "string" ? fields : new URLSearchParams(fields).toString(),
  });
