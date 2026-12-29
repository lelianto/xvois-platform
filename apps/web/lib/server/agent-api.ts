import {
  type AgentActor,
  type AgentScope,
  type AgentTokenReader,
  type AuditLog,
  agentResources,
  authorize,
  isAllowed,
} from "@xvois/identity";
import type { SiteDetails, SiteService, SiteSummary } from "@xvois/onboarding";
import { XvoisError, type XvoisErrorCode } from "@xvois/shared";
import { z } from "zod";
import { answerMcp, INTERNAL_ERROR, INVALID_PARAMS, type McpToolCall, rpcError } from "./mcp-http";
import { getPlatform } from "./platform";
import { clientAddress, createRateLimit } from "./rate-limit";
import { logError } from "./log";

/** Everything that an agent can do for a person. Nothing else has a route or a tool. */
export interface AgentApi {
  list(request: Request): Promise<Response>;
  get(request: Request, domain: string): Promise<Response>;
  refresh(request: Request, domain: string): Promise<Response>;
  pause(request: Request, domain: string): Promise<Response>;
  /** The same four actions as tools, over streamable HTTP without sessions. */
  mcp(request: Request): Promise<Response>;
}

export interface AgentApiOptions {
  publicUrl: string;
  tokens: AgentTokenReader;
  sites: Pick<SiteService, "list" | "get" | "refresh" | "pause">;
  audit: AuditLog;
  now?: () => number;
  onError?: (error: unknown) => void;
  /** Requests per address per minute. Assistants on a server send those of many people from one address. */
  perClient?: number;
  /** Requests per grant per minute. */
  perGrant?: number;
}

type Action = "sites.read" | "sites.refresh" | "sites.pause";

const SCOPE_OF: Record<Action, AgentScope> = {
  "sites.read": "sites:read",
  "sites.refresh": "sites:refresh",
  "sites.pause": "sites:pause",
};

/** Errors that the agent or its person can act on. Any other error is a server problem and stays in the log. */
const STATUS: Partial<Record<XvoisErrorCode, number>> = {
  VALIDATION_FAILED: 400,
  INVALID_ARGUMENTS: 400,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  BLOCKED_BY_ROBOTS: 422,
  BLOCKED_BY_WEBSITE: 422,
  FETCH_FAILED: 422,
  FETCH_TIMEOUT: 422,
  TOO_MANY_REDIRECTS: 422,
  RESPONSE_TOO_LARGE: 422,
  UNSUPPORTED_CONTENT_TYPE: 422,
  RATE_LIMITED: 429,
};

const HEADERS = { "Cache-Control": "no-store" };
const DOMAIN = /^(?=.{1,253}$)[a-z0-9-]+(\.[a-z0-9-]+)+$/;

/** Named field by field, so that a new field of a site never reaches an agent by accident. */
const summaryForAgent = ({ domain, host, name, state, notice, updatedAt }: SiteSummary) => ({
  domain,
  host,
  name,
  state,
  ...(notice ? { notice } : {}),
  updatedAt,
});

/** Leaves out `claim`, because it holds the token that proves the domain. */
const detailsForAgent = (site: SiteDetails) => ({
  ...summaryForAgent(site),
  ...(site.ownership ? { ownership: { status: site.ownership.status, verifiedAt: site.ownership.verifiedAt } } : {}),
  pages: site.pages,
  offers: site.offers,
  statements: site.statements,
  readAt: site.readAt,
  ...(site.approvedUntil ? { approvedUntil: site.approvedUntil } : {}),
  links: site.links,
});

export function createAgentApi(options: AgentApiOptions): AgentApi {
  const { tokens, sites, audit } = options;
  const { origin } = new URL(options.publicUrl);
  const [mcpResource, apiResource] = agentResources(options.publicUrl);
  const onError = options.onError ?? ((error: unknown) => logError("agent request failed", error));
  const perMinute = { total: 6_000, windowMs: 60_000, now: options.now };
  const clientLimit = createRateLimit({ ...perMinute, perClient: options.perClient ?? 600 });
  const grantLimit = createRateLimit({ ...perMinute, perClient: options.perGrant ?? 60 });

  /** Each one loads many pages from the website of the owner. */
  const refreshLimit = createRateLimit({ perClient: 6, total: 1_000, windowMs: 3_600_000, now: options.now });

  /** RFC 6750 and RFC 9728. The scope tells the client what to ask the person for. */
  function challenge(resource: string, scope: AgentScope, error?: { code: string; text: string }): Record<string, string> {
    const metadata = `${origin}/.well-known/oauth-protected-resource${new URL(resource).pathname}`;
    const reason = error ? `error="${error.code}", error_description="${error.text}", ` : "";
    return { "WWW-Authenticate": `Bearer ${reason}resource_metadata="${metadata}", scope="${scope}"` };
  }

  /** Limits, origin and token, for both doors. */
  async function enter(request: Request, resource: string): Promise<AgentActor | Response> {
    const wait = clientLimit(clientAddress(request.headers));
    if (wait > 0) return slowDown(wait);
    // Programs send no origin. A page of another site has no business here, whatever token it holds.
    const from = request.headers.get("origin");
    if (from !== null && from !== origin) return refuse("FORBIDDEN", "Pages of other sites cannot use this address.");
    let actor: AgentActor;
    try {
      actor = await tokens.read(request, resource);
    } catch (error) {
      if (!(error instanceof XvoisError) || error.code !== "UNAUTHENTICATED") return serverProblem(error);
      const wrong = error.details.problem === "TOKEN_MISSING" ? undefined : { code: "invalid_token", text: "The token is not valid here." };
      return refuse("UNAUTHENTICATED", error.message, 401, challenge(resource, "sites:read", wrong));
    }
    const slowed = grantLimit(actor.grantId);
    return slowed > 0 ? slowDown(slowed) : actor;
  }

  /** The one way to act for a person: rights first, then the work, and an audit entry for whatever came out. */
  async function perform<T>(actor: AgentActor, action: Action, domain: string | undefined, work: () => Promise<T>): Promise<T> {
    const record = async (result: "ok" | "refused" | "failed", detail?: string) => {
      const entry = { actor, action, result, ...(domain ? { target: domain } : {}), ...(detail ? { detail } : {}) };
      // The action is done or refused already. Telling the agent otherwise would make it try again.
      await audit.record(entry).catch(onError);
    };
    try {
      if (!actor.scopes.includes(SCOPE_OF[action])) throw new MissingScope(SCOPE_OF[action]);
      // A list has no domain. It is filtered by the sites of the grant instead.
      if (domain !== undefined) authorize(actor, action, { domain });
      const value = await work();
      await record("ok");
      return value;
    } catch (error) {
      const code = error instanceof XvoisError && STATUS[error.code] ? error.code : "ACTION_FAILED";
      await record(code === "FORBIDDEN" || code === "NOT_FOUND" ? "refused" : "failed", code);
      throw error;
    }
  }

  const run = {
    list: (actor: AgentActor) =>
      perform(actor, "sites.read", undefined, async () => {
        const found = await sites.list(actor);
        return { sites: found.filter(({ domain }) => isAllowed(actor, "sites.read", { domain })).map(summaryForAgent) };
      }),
    get: (actor: AgentActor, domain: string) => one(actor, "sites.read", domain, (name) => sites.get(actor, name)),
    refresh: (actor: AgentActor, domain: string) =>
      one(actor, "sites.refresh", domain, async (name) => {
        if (refreshLimit(`${actor.accountId} ${name}`) > 0) {
          throw new XvoisError("RATE_LIMITED", "Agents can have this website read 6 times an hour. Try again later.");
        }
        return sites.refresh(actor, name);
      }),
    pause: (actor: AgentActor, domain: string) => one(actor, "sites.pause", domain, (name) => sites.pause(actor, name)),
  };

  async function one(actor: AgentActor, action: Action, given: string, work: (domain: string) => Promise<SiteDetails>) {
    const domain = given.toLowerCase();
    if (!DOMAIN.test(domain)) throw new XvoisError("NOT_FOUND", "There is no such site.");
    return perform(actor, action, domain, async () => detailsForAgent(await work(domain)));
  }

  function serverProblem(error: unknown): Response {
    onError(error);
    return refuse("ACTION_FAILED", "Something went wrong. Try again later.", 500);
  }

  async function answer(request: Request, work: (actor: AgentActor) => Promise<object>): Promise<Response> {
    const actor = await enter(request, apiResource);
    if (actor instanceof Response) return actor;
    try {
      return Response.json(await work(actor), { headers: HEADERS });
    } catch (error) {
      if (error instanceof MissingScope) return refuse(error.code, error.message, 403, scopeChallenge(apiResource, error));
      if (error instanceof XvoisError && STATUS[error.code]) return refuse(error.code, error.message);
      return serverProblem(error);
    }
  }

  const scopeChallenge = (resource: string, error: MissingScope) =>
    challenge(resource, error.scope, { code: "insufficient_scope", text: error.message });

  async function callTool(actor: AgentActor, { id, name, args, finish, fail }: McpToolCall): Promise<Response> {
    const tool = TOOLS.find((known) => known.name === name);
    if (!tool) return rpcError(id, INVALID_PARAMS, "Unknown tool.", 200);
    try {
      let value: object;
      if (tool.run === "list") {
        if (!z.strictObject({}).safeParse(args ?? {}).success) return fail("This tool takes no arguments.");
        value = await run.list(actor);
      } else {
        const { data } = z.strictObject({ domain: z.string() }).safeParse(args);
        if (!data) return fail("Send the domain of the site and nothing else, for example shop.example.");
        value = await run[tool.run](actor, data.domain);
      }
      // Clients that cannot read structured content find the same as text.
      return finish({ content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value, isError: false });
    } catch (error) {
      if (error instanceof MissingScope) return rpcError(id, FORBIDDEN, error.message, 403, scopeChallenge(mcpResource, error));
      if (error instanceof XvoisError && STATUS[error.code]) return fail(error.message);
      onError(error);
      return rpcError(id, INTERNAL_ERROR, "Something went wrong. Try again later.", 500);
    }
  }

  return {
    list: (request) => answer(request, run.list),
    get: (request, domain) => answer(request, (actor) => run.get(actor, domain)),
    refresh: (request, domain) => answer(request, (actor) => run.refresh(actor, domain)),
    pause: (request, domain) => answer(request, (actor) => run.pause(actor, domain)),

    async mcp(request) {
      const actor = await enter(request, mcpResource);
      if (actor instanceof Response) return actor;
      return answerMcp(request, {
        server: "sites",
        instructions: INSTRUCTIONS,
        tools: TOOL_LIST,
        call: (call) => callTool(actor, call),
      });
    },
  };
}

class MissingScope extends XvoisError {
  constructor(readonly scope: AgentScope) {
    super("FORBIDDEN", `This agent does not have the right ${scope}.`);
  }
}

function refuse(code: XvoisErrorCode, message: string, status = STATUS[code] ?? 500, headers: Record<string, string> = {}): Response {
  return Response.json({ error: { code, message } }, { status, headers: { ...HEADERS, ...headers } });
}

const slowDown = (wait: number) => refuse("RATE_LIMITED", "Too many requests. Try again shortly.", 429, { "Retry-After": String(wait) });

const INSTRUCTIONS =
  "Shows the websites that a person runs with XVOIS and the state of their agents. It can read a website again or take an agent " +
  "offline. Only the person can approve content or prices and put an agent online, in their account at XVOIS.";

/** Outside the range that the specification keeps for itself. The status and `WWW-Authenticate` say the rest. */
const FORBIDDEN = -31403;

const NO_ARGUMENTS = { type: "object", properties: {}, additionalProperties: false };
const ONE_SITE = {
  type: "object",
  properties: { domain: { type: "string", description: "The domain of the site, for example shop.example" } },
  required: ["domain"],
  additionalProperties: false,
};

const TOOLS = [
  {
    run: "list",
    name: "list_sites",
    title: "List sites",
    description: "Lists the websites of this person that you may see, with the state of each agent.",
    inputSchema: NO_ARGUMENTS,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    run: "get",
    name: "get_site",
    title: "Look at a site",
    description:
      "Shows one site: its state, the pages and prices that were read, what the owner approved and until when. In statements of " +
      "the owner, a price amount is in the smallest unit of its currency: 1900 with USD means 19.00.",
    inputSchema: ONE_SITE,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    run: "refresh",
    name: "refresh_site",
    title: "Read a website again",
    description:
      "Reads the website again. Content that changed loses its approval, and the agent stops using it until the person approves it.",
    inputSchema: ONE_SITE,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
  },
  {
    run: "pause",
    name: "pause_site",
    title: "Take an agent offline",
    description: "Takes the agent of a site offline at once. You cannot undo this. Only the person can put it back online.",
    inputSchema: ONE_SITE,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  },
] as const;

const TOOL_LIST = TOOLS.map(({ run: _run, ...tool }) => tool);

let shared: AgentApi | undefined;

export function getAgentApi(): AgentApi {
  if (!shared) {
    const { publicUrl, agentTokens, sites, audit } = getPlatform();
    shared = createAgentApi({ publicUrl, tokens: agentTokens, sites, audit });
  }
  return shared;
}
