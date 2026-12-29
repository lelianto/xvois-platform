import {
  AGENT_SCOPES,
  type AgentScope,
  type AuditLog,
  agentResources,
  authorize,
  type ClientDocuments,
  type ClientProof,
  type CurrentSession,
  type Delegation,
  matchesRedirect,
  type OAuthClient,
  OAuthError,
  type OAuthErrorCode,
  type TokenAnswer,
} from "@xvois/identity";
import type { SiteService } from "@xvois/onboarding";
import { XvoisError } from "@xvois/shared";
import { z } from "zod";
import type { Api } from "./api";
import { readBody } from "./body";
import { getPlatform } from "./platform";
import { clientAddress, createRateLimit } from "./rate-limit";
import { logError } from "./log";

/** What each right means for the person who gives it. */
export const SCOPE_TEXT: Record<AgentScope, string> = {
  "sites:read": "See your sites: their state, their content and their prices.",
  "sites:refresh": "Ask XVOIS to read your website again.",
  "sites:pause": "Take an agent of yours offline. Only you can put it back online.",
};

/** Token requests need no cookie, so programs on any origin may send them. */
const HEADERS = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };
const MAX_QUERY = 8_000;

const domains = z.union([z.literal("all"), z.array(z.string().min(1).max(253)).max(100)]);
const scopes = z.array(z.enum(AGENT_SCOPES)).max(AGENT_SCOPES.length);
const decisionBody = z.strictObject({ query: z.string().max(MAX_QUERY), approve: z.boolean(), scopes, domains });
const agentBody = z.strictObject({ name: z.string().max(200), scopes, domains });

export interface OauthHttp {
  /** For the consent page. */
  request(request: Request): Promise<Response>;
  decision(request: Request): Promise<Response>;
  /** For client programs. */
  token(request: Request): Promise<Response>;
  revoke(request: Request): Promise<Response>;
  /** For the account page. */
  grants: {
    list(request: Request): Promise<Response>;
    addAgent(request: Request): Promise<Response>;
    rotate(request: Request, id: string): Promise<Response>;
    revoke(request: Request, id: string): Promise<Response>;
  };
}

export interface OauthHttpOptions {
  publicUrl: string;
  api: Api;
  clients: ClientDocuments;
  delegation: Delegation;
  sites: Pick<SiteService, "list">;
  audit: AuditLog;
  now?: () => number;
  onError?: (error: unknown) => void;
  /** Token requests per address per minute. Assistants on a server send those of many people from one address. */
  perClient?: number;
}

export function oauthPreflight(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      ...HEADERS,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type, MCP-Protocol-Version",
      "Access-Control-Max-Age": "3600",
    },
  });
}

/** RFC 8414. */
export function authorizationServerMetadata(publicUrl: string) {
  const { origin } = new URL(publicUrl);
  const methods = ["none", "client_secret_basic", "client_secret_post"];
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    scopes_supported: AGENT_SCOPES,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token", "client_credentials"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: methods,
    revocation_endpoint_auth_methods_supported: methods,
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    protected_resources: agentResources(publicUrl),
  };
}

export const metadataResponse = (body: object) =>
  Response.json(body, { headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=3600" } });

/** RFC 9728. The path of the resource comes after the well-known name. The root describes the MCP server, for clients that look there. */
export function protectedResourceMetadata(publicUrl: string, path: readonly string[] | undefined): Response {
  const { origin } = new URL(publicUrl);
  const [mcp] = agentResources(publicUrl);
  const resource = path?.length ? agentResources(publicUrl).find((known) => known === `${origin}/${path.join("/")}`) : mcp;
  if (!resource) return Response.json({ error: "not_found" }, { status: 404, headers: HEADERS });
  return metadataResponse({
    resource,
    authorization_servers: [origin],
    scopes_supported: AGENT_SCOPES,
    bearer_methods_supported: ["header"],
    resource_name: "XVOIS",
  });
}

interface AuthorizeRequest {
  client: OAuthClient;
  redirectUri: string;
  /** Adds the answer to the checked address. */
  answer(fields: Record<string, string>): string;
  challenge: string;
  resource: string;
  scopes: AgentScope[];
}

/** An authorize request that does not work. `redirectTo` is there only when the client and its address are known to be right. */
class BadAuthorizeRequest extends Error {
  constructor(
    readonly problem: string,
    message: string,
    readonly redirectTo?: string,
  ) {
    super(message);
  }
}

export function createOauthHttp(options: OauthHttpOptions): OauthHttp {
  const { api, clients, delegation, sites, audit } = options;
  const { origin: issuer } = new URL(options.publicUrl);
  const resources: readonly string[] = agentResources(options.publicUrl);
  const now = options.now ?? Date.now;
  const onError = options.onError ?? ((error: unknown) => logError("oauth request failed", error));
  const limit = createRateLimit({ perClient: options.perClient ?? 300, total: 3_000, windowMs: 60_000, now });
  // Each one can make XVOIS contact an address that a stranger chose.
  const documentLimit = createRateLimit({ perClient: 30, total: 600, windowMs: 60_000, now });

  /** Checks the client and its address first. Until both are right, nothing may be sent anywhere. */
  async function readAuthorize(query: string, session: CurrentSession): Promise<AuthorizeRequest> {
    if (query.length > MAX_QUERY) throw new BadAuthorizeRequest("INVALID_REQUEST", "This request is too long.");
    const fields = new URLSearchParams(query);
    const one = (name: string): string | undefined => {
      const values = fields.getAll(name);
      return values.length === 1 && values[0] ? values[0] : undefined;
    };
    if (documentLimit(session.account.id) > 0) throw new XvoisError("RATE_LIMITED", "Too many requests. Try again in a minute.");
    let client: OAuthClient;
    try {
      client = await clients.load(one("client_id") ?? "");
    } catch (error) {
      if (error instanceof OAuthError) throw new BadAuthorizeRequest("CLIENT_INVALID", error.message);
      throw error;
    }
    const redirectUri = one("redirect_uri");
    if (!redirectUri || !matchesRedirect(client.redirectUris, redirectUri)) {
      const message = `The address for the answer is not one that ${client.host} registered, so XVOIS does not send anything there.`;
      throw new BadAuthorizeRequest("REDIRECT_INVALID", message);
    }

    const state = one("state");
    const answer = (values: Record<string, string>) => {
      const added = new URLSearchParams({ ...values, ...(state ? { state } : {}), iss: issuer });
      return `${redirectUri}${redirectUri.includes("?") ? "&" : "?"}${added}`;
    };
    const refuse = (code: OAuthErrorCode, message: string) =>
      new BadAuthorizeRequest(code.toUpperCase(), message, answer({ error: code, error_description: message }));

    // RFC 8707 allows more than one resource, but a token of XVOIS is for exactly one.
    const repeated = [...new Set(fields.keys())].some((name) => name !== "resource" && fields.getAll(name).length > 1);
    if (repeated) throw refuse("invalid_request", "The request has a field twice.");
    const responseType = one("response_type");
    if (!responseType) throw refuse("invalid_request", "The request has no response_type.");
    if (responseType !== "code") throw refuse("unsupported_response_type", "XVOIS answers with a code only.");
    if ((one("response_mode") ?? "query") !== "query") throw refuse("invalid_request", "XVOIS answers in the query only.");
    const challenge = one("code_challenge");
    // Without a method the old rule means "plain", which protects nothing.
    if (!challenge || one("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
      throw refuse("invalid_request", "The request needs PKCE with a code_challenge and the method S256.");
    }
    const resource = one("resource");
    if (!resource || !resources.includes(resource)) {
      throw refuse("invalid_target", `The request must name one resource: ${resources.join(" or ")}.`);
    }
    const asked = scopeList(one("scope")) ?? ["sites:read"];
    const known = AGENT_SCOPES.filter((scope) => asked.includes(scope));
    if (known.length === 0 || asked.some((scope) => !AGENT_SCOPES.some((other) => other === scope))) {
      throw refuse("invalid_scope", `XVOIS knows these scopes: ${AGENT_SCOPES.join(", ")}.`);
    }
    return { client, redirectUri, answer, challenge, resource, scopes: known };
  }

  async function withAuthorize(
    query: string,
    session: CurrentSession,
    work: (asked: AuthorizeRequest) => Promise<object>,
  ): Promise<object | Response> {
    let asked: AuthorizeRequest;
    try {
      asked = await readAuthorize(query, session);
    } catch (error) {
      if (!(error instanceof BadAuthorizeRequest)) throw error;
      const { message, problem, redirectTo } = error;
      return Response.json(
        { error: { code: "VALIDATION_FAILED", message, problem, ...(redirectTo ? { redirectTo } : {}) } },
        { status: 422, headers: { "Cache-Control": "no-store" } },
      );
    }
    return work(asked);
  }

  async function requireOwnSites(session: CurrentSession, wanted: "all" | string[]): Promise<void> {
    if (wanted === "all") return;
    const own = new Set((await sites.list(session.actor)).map(({ domain }) => domain));
    if (wanted.some((domain) => !own.has(domain))) throw new XvoisError("VALIDATION_FAILED", "Choose only sites of your account.");
  }

  /** The shared part of `/oauth/token` and `/oauth/revoke`: limit, form, client, and errors in the format of OAuth. */
  async function answerForm(
    request: Request,
    work: (field: (name: string) => string | undefined, proof: () => ClientProof) => Promise<object>,
  ): Promise<Response> {
    const wait = limit(clientAddress(request.headers));
    if (wait > 0) return tooMany("Too many requests.", wait);
    try {
      if (!/^application\/x-www-form-urlencoded\b/i.test(request.headers.get("content-type") ?? "")) {
        throw new OAuthError("invalid_request", "Send the request as application/x-www-form-urlencoded.");
      }
      const text = await readBody(request);
      if (text === undefined) return oauthRefusal("invalid_request", "The request is too large.", 413);
      const fields = new URLSearchParams(text);
      const names = [...fields.keys()];
      if (new Set(names).size !== names.length) throw new OAuthError("invalid_request", "The request has a field twice.");
      // OAuth treats a field without a value as if it was left out.
      const field = (name: string) => fields.get(name) || undefined;
      return Response.json(await work(field, () => readProof(request.headers.get("authorization"), field)), { headers: HEADERS });
    } catch (error) {
      if (error instanceof OAuthError) return oauthRefusal(error.code, error.message);
      if (error instanceof XvoisError && error.code === "RATE_LIMITED") return tooMany(error.message, 60);
      onError(error);
      return oauthRefusal("server_error", "Something went wrong. Try again later.", 500);
    }
  }

  return {
    request: api.signedIn({}, async ({ request, session }) =>
      withAuthorize(new URL(request.url).search.slice(1), session, async ({ client, redirectUri, scopes }) => ({
        client: { id: client.id, name: client.name, host: client.host, ...(client.uri ? { uri: client.uri } : {}) },
        scopes: scopes.map((scope) => ({ scope, text: SCOPE_TEXT[scope] })),
        redirectHost: new URL(redirectUri).host,
        sites: (await sites.list(session.actor)).map(({ domain, name }) => ({ domain, name })),
      })),
    ),

    decision: api.signedIn({ body: decisionBody }, async ({ body, session }) =>
      withAuthorize(body.query, session, async (asked) => {
        const { actor } = session;
        if (!body.approve) {
          await audit.record({ actor, action: "grant.declined", result: "ok", detail: asked.client.id });
          return { redirectTo: asked.answer({ error: "access_denied" }) };
        }
        authorize(actor, "agents.authorize", { now: now() });
        if (body.scopes.some((scope) => !asked.scopes.includes(scope))) {
          throw new XvoisError("VALIDATION_FAILED", "The assistant did not ask for this right.");
        }
        await requireOwnSites(session, body.domains);
        const { client, redirectUri, challenge, resource } = asked;
        const input = { client, redirectUri, challenge, resource, scopes: body.scopes, domains: body.domains };
        const { code } = await delegation.approve(actor, input);
        return { redirectTo: asked.answer({ code }) };
      }),
    ),

    token: (request) =>
      answerForm(request, async (field, proof) => {
        const type = field("grant_type");
        const resource = field("resource");
        const scopes = scopeList(field("scope"));
        const needed = (name: string): string => {
          const value = field(name);
          if (!value) throw new OAuthError("invalid_request", `The request has no ${name}.`);
          return value;
        };
        switch (type) {
          case undefined:
            throw new OAuthError("invalid_request", "The request has no grant_type.");
          case "authorization_code": {
            const [verifier, redirectUri] = [field("code_verifier"), field("redirect_uri")];
            return tokenBody(await delegation.exchangeCode({ ...proof(), code: needed("code"), verifier, redirectUri, resource }));
          }
          case "refresh_token":
            return tokenBody(await delegation.refresh({ ...proof(), token: needed("refresh_token"), resource, scopes }));
          case "client_credentials":
            return tokenBody(await delegation.clientCredentials({ ...proof(), resource, scopes }));
          default:
            throw new OAuthError("unsupported_grant_type", "Use authorization_code, refresh_token or client_credentials.");
        }
      }),

    revoke: (request) =>
      answerForm(request, async (field, proof) => {
        const token = field("token");
        if (!token) throw new OAuthError("invalid_request", "The request has no token.");
        await delegation.revokeToken({ ...proof(), token });
        return {};
      }),

    grants: {
      list: api.signedIn({}, async ({ session }) => ({ grants: await delegation.list(session.account.id) })),
      addAgent: api.signedIn({ body: agentBody }, async ({ body, session }) => {
        authorize(session.actor, "agents.authorize", { now: now() });
        await requireOwnSites(session, body.domains);
        return delegation.registerAgent(session.actor, body);
      }),
      rotate: (request, id) =>
        api.signedIn({}, async ({ session }) => ({ clientSecret: await delegation.rotateSecret(session.actor, id) }))(request),
      revoke: (request, id) =>
        api.signedIn({}, async ({ session }) => {
          await delegation.revoke(session.actor, id);
          return { revoked: true };
        })(request),
    },
  };
}

const scopeList = (value: string | undefined) => value?.split(" ").filter(Boolean);

const tokenBody = ({ accessToken, expiresIn, scopes, refreshToken }: TokenAnswer) => ({
  access_token: accessToken,
  token_type: "Bearer",
  expires_in: expiresIn,
  scope: scopes.join(" "),
  ...(refreshToken ? { refresh_token: refreshToken } : {}),
});

/** The client id and secret come in the header or in the form, never in both. In the header both are form encoded. */
function readProof(header: string | null, field: (name: string) => string | undefined): ClientProof {
  const [clientId, clientSecret] = [field("client_id"), field("client_secret")];
  if (header === null) {
    if (!clientId) throw new OAuthError("invalid_client", "The request has no client_id.");
    return { clientId, ...(clientSecret ? { clientSecret } : {}) };
  }
  const pair = Buffer.from(/^Basic +([A-Za-z0-9+/]+=*)$/i.exec(header)?.[1] ?? "", "base64").toString("utf8");
  const at = pair.indexOf(":");
  if (at < 1) throw new OAuthError("invalid_client", "The Authorization header cannot be read.");
  const decode = (value: string) => {
    try {
      return decodeURIComponent(value.replaceAll("+", " "));
    } catch {
      throw new OAuthError("invalid_client", "The Authorization header cannot be read.");
    }
  };
  const proof = { clientId: decode(pair.slice(0, at)), clientSecret: decode(pair.slice(at + 1)) };
  if (clientSecret || (clientId && clientId !== proof.clientId)) {
    throw new OAuthError("invalid_request", "Send the client id and secret in one place only.");
  }
  return proof;
}

function oauthRefusal(error: string, description: string, status = error === "invalid_client" ? 401 : 400, headers = {}): Response {
  return Response.json(
    { error, error_description: description },
    { status, headers: { ...HEADERS, ...(status === 401 ? { "WWW-Authenticate": 'Basic realm="XVOIS"' } : {}), ...headers } },
  );
}

const tooMany = (message: string, wait: number) => oauthRefusal("temporarily_unavailable", message, 429, { "Retry-After": String(wait) });

let shared: OauthHttp | undefined;

export function getOauthHttp(): OauthHttp {
  shared ??= createOauthHttp(getPlatform());
  return shared;
}
