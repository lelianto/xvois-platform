import { type AgentActor, type AgentScope, isAllowed, SITE_ACTIONS } from "@xvois/identity";
import { beforeEach, describe, expect, it } from "vitest";
import { API, createWorld, MCP, ORIGIN, OWNER_EMAIL, PROOF_TOKEN, signedInAs, type World } from "./agent-access-fixture.js";

let world: World;
let grantId: string;

beforeEach(() => {
  world = createWorld();
});

/** The token of an agent that Ana added. */
async function tokenFor(
  resource = API,
  rights: { scopes?: AgentScope[]; domains?: "all" | string[] } = {},
  accountId = "ana",
): Promise<string> {
  const { clientId, clientSecret, grant } = await world.delegation.registerAgent(signedInAs(accountId, world.now).actor, {
    name: "Nightly",
    scopes: ["sites:read", "sites:refresh", "sites:pause"],
    domains: "all",
    ...rights,
  });
  grantId = grant.id;
  return (await world.delegation.clientCredentials({ clientId, clientSecret, resource })).accessToken;
}

type Headers = Record<string, string>;
const bearer = (token: string): Headers => ({ authorization: `Bearer ${token}` });
const rest = (method: string, path: string, headers: Headers = {}) => new Request(`${API}${path}`, { method, headers });
const actions = async () =>
  (await world.audit.list("ana"))
    .filter(({ action }) => action.startsWith("sites."))
    .map(({ action, target, result, detail }) => [action, target, result, detail].filter(Boolean).join(" "));

describe("REST API", () => {
  const list = (headers: Headers) => world.agentApi.list(rest("GET", "/sites", headers));
  const get = (domain: string, headers: Headers) => world.agentApi.get(rest("GET", `/sites/${domain}`, headers), domain);
  const pause = (domain: string, headers: Headers) => world.agentApi.pause(rest("POST", `/sites/${domain}/pause`, headers), domain);
  const refresh = (domain: string, headers: Headers) => world.agentApi.refresh(rest("POST", `/sites/${domain}/refresh`, headers), domain);

  it("lets an agent list, read, refresh and pause the sites of its person", async () => {
    const as = bearer(await tokenFor());
    const listed = await list(as);
    expect(listed.headers.get("cache-control")).toBe("no-store");
    expect(await listed.json()).toEqual({
      sites: ["shop.example", "blog.example"].map((domain) => ({
        domain,
        host: `www.${domain}`,
        name: `Shop ${domain}`,
        state: "live",
        updatedAt: "2026-12-24T08:00:00.000Z",
      })),
    });
    expect(await (await get("shop.example", as)).json()).toMatchObject({ domain: "shop.example", pages: [{ title: "Home" }] });
    expect(await (await refresh("shop.example", as)).json()).toMatchObject({ readAt: "1970-01-01T00:00:00.001Z" });
    expect(await (await pause("shop.example", as)).json()).toMatchObject({ state: "paused" });
    expect(await actions()).toEqual([
      "sites.pause shop.example ok",
      "sites.refresh shop.example ok",
      "sites.read shop.example ok",
      "sites.read ok",
    ]);
  });

  it("shows no email, no proof token and no field that nobody chose to show", async () => {
    const as = bearer(await tokenFor());
    for (const response of [
      await list(as),
      await get("shop.example", as),
      await refresh("shop.example", as),
      await pause("shop.example", as),
    ]) {
      const text = await response.text();
      expect(text).toContain("shop.example");
      for (const secret of [OWNER_EMAIL, PROOF_TOKEN, "claim", "ownerEmail"]) expect(text).not.toContain(secret);
    }
  });

  it("asks for a token and says where to get one", async () => {
    const response = await list({});
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/api/v1", scope="sites:read"`,
    );
    expect(await response.json()).toMatchObject({ error: { code: "UNAUTHENTICATED", message: expect.any(String) } });
  });

  it("never accepts a session cookie or a token in the address", async () => {
    const token = await tokenFor();
    expect((await list({ cookie: "__Host-session=valid-session-of-ana" })).status).toBe(401);
    expect((await world.agentApi.list(rest("GET", `/sites?access_token=${token}`))).status).toBe(401);
    expect(world.sites.calls).toEqual([]);
  });

  it("refuses a token for the MCP server, a wrong one, an old one and a revoked one", async () => {
    const refused = async (headers: Headers) => {
      const response = await list(headers);
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toContain('error="invalid_token"');
    };
    await refused(bearer(await tokenFor(MCP)));
    await refused(bearer("nonsense"));
    const token = await tokenFor();
    expect((await list(bearer(token))).status).toBe(200);
    await world.delegation.revoke(signedInAs("ana", world.now).actor, grantId);
    await refused(bearer(token));
    const other = await tokenFor();
    world.now += 15 * 60_000;
    await refused(bearer(other));
  });

  it("names the missing scope, so that the client can ask the person for it", async () => {
    const response = await pause("shop.example", bearer(await tokenFor(API, { scopes: ["sites:read"] })));
    expect(response.status).toBe(403);
    const header = response.headers.get("www-authenticate");
    expect(header).toContain('error="insufficient_scope"');
    expect(header).toContain('scope="sites:pause"');
    expect(header).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/api/v1"`);
    expect(await response.json()).toMatchObject({ error: { code: "FORBIDDEN" } });
    expect(await actions()).toEqual(["sites.pause shop.example refused FORBIDDEN"]);
    expect(world.sites.calls).toEqual([]);
  });

  it("keeps an agent inside the sites of its grant", async () => {
    const as = bearer(await tokenFor(API, { domains: ["shop.example"] }));
    const { sites } = (await (await list(as)).json()) as { sites: Array<{ domain: string }> };
    expect(sites.map(({ domain }) => domain)).toEqual(["shop.example"]);
    const outside = await pause("blog.example", as);
    expect(outside.status).toBe(403);
    expect(outside.headers.get("www-authenticate")).toBeNull();
    expect(await actions()).toContain("sites.pause blog.example refused FORBIDDEN");
  });

  it("filters the list again, should the service return too much", async () => {
    const as = bearer(await tokenFor(API, { domains: ["shop.example"] }));
    const { actor } = signedInAs("ana", world.now);
    const everything = await world.sites.list(actor);
    world.sites.list = async () => everything;
    expect(((await (await list(as)).json()) as { sites: unknown[] }).sites).toHaveLength(1);
  });

  it("answers the same for a site of somebody else and one that does not exist", async () => {
    const as = bearer(await tokenFor());
    const [other, none] = [await pause("other.example", as), await pause("none.example", as)];
    expect([other.status, none.status]).toEqual([404, 404]);
    expect(await other.text()).toBe(await none.text());
    expect((await get("../../x", as)).status).toBe(404);
    expect(await actions()).toContain("sites.pause other.example refused NOT_FOUND");
  });

  it("gives an agent no right that needs a person", async () => {
    const token = await tokenFor();
    const actor: AgentActor = await world.delegation.read({ headers: new Headers(bearer(token)) }, API);
    const allowed = SITE_ACTIONS.filter((action) => isAllowed(actor, action, { domain: "shop.example" }));
    expect(allowed).toEqual(["sites.read", "sites.refresh", "sites.pause"]);
    const { sites } = world;
    const nothing = { pages: [], offers: [], statements: [] };
    for (const attempt of [
      sites.verify(actor, "shop.example", "dns-txt"),
      sites.approve(actor, "shop.example", nothing),
      sites.publish(actor, "shop.example"),
      sites.remove(actor, "shop.example"),
    ]) {
      await expect(attempt).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    // The agent API itself has no other door.
    expect(Object.keys(world.agentApi).sort()).toEqual(["get", "list", "mcp", "pause", "refresh"]);
  });

  it("refuses pages of other sites", async () => {
    const as = bearer(await tokenFor());
    expect((await list({ ...as, origin: "https://evil.example" })).status).toBe(403);
    expect((await list({ ...as, origin: "null" })).status).toBe(403);
    expect((await list({ ...as, origin: ORIGIN })).status).toBe(200);
  });

  it("limits each grant on its own", async () => {
    world = createWorld({ perGrant: 1 });
    const [first, second] = [bearer(await tokenFor()), bearer(await tokenFor())];
    expect((await list(first)).status).toBe(200);
    const slowed = await list(first);
    expect(slowed.status).toBe(429);
    expect(Number(slowed.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await list(second)).status).toBe(200);
  });

  it("does not let agents load the website of an owner again and again", async () => {
    const as = bearer(await tokenFor());
    for (let i = 0; i < 6; i += 1) expect((await refresh("shop.example", as)).status).toBe(200);
    expect((await refresh("shop.example", bearer(await tokenFor()))).status).toBe(429);
    expect((await refresh("blog.example", as)).status).toBe(200);
  });

  it("limits each address, also without a token", async () => {
    world = createWorld({ perClient: 1 });
    expect((await list({})).status).toBe(401);
    expect((await list({})).status).toBe(429);
  });

  it("hides a problem of the server and records that the action failed", async () => {
    const as = bearer(await tokenFor());
    world.sites.pause = async () => {
      throw new Error("database password");
    };
    const response = await pause("shop.example", as);
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("password");
    expect(world.errors).toHaveLength(1);
    expect(await actions()).toEqual(["sites.pause shop.example failed ACTION_FAILED"]);
  });
});

const VERSION = "2026-07-28";
const META = {
  "io.modelcontextprotocol/protocolVersion": VERSION,
  "io.modelcontextprotocol/clientCapabilities": {},
};
interface Rpc {
  jsonrpc: string;
  id?: unknown;
  result?: Record<string, unknown> & { isError?: boolean; content?: Array<{ text: string }>; structuredContent?: Record<string, unknown> };
  error?: { code: number; message: string; data?: { supported: string[]; requested: string } };
}

describe("MCP server", () => {
  let as: Headers;
  beforeEach(async () => {
    as = bearer(await tokenFor(MCP));
  });

  const send = (body: unknown, headers: Headers = {}, auth = as) =>
    world.agentApi.mcp(
      new Request(MCP, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...auth, ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
    );
  const message = (method: string, params: Record<string, unknown> = {}) => ({ jsonrpc: "2.0", id: 1, method, params });
  /** A request of the current revision, with everything that it asks for. */
  const modern = (method: string, params: Record<string, unknown> = {}, headers: Headers = {}, auth = as) =>
    send(
      message(method, { ...params, _meta: META }),
      {
        "mcp-protocol-version": VERSION,
        "mcp-method": method,
        ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}),
        ...headers,
      },
      auth,
    );
  const call = (name: string, args: object = {}, auth = as) => modern("tools/call", { name, arguments: args }, {}, auth);
  const rpc = async (response: Response) => (await response.json()) as Rpc;

  it("says what it is", async () => {
    const response = await modern("server/discover");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/^application\/json/);
    expect(response.headers.get("mcp-session-id")).toBeNull();
    expect(await rpc(response)).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: {
        resultType: "complete",
        supportedVersions: [VERSION, "2025-11-25", "2025-06-18"],
        capabilities: { tools: {} },
        ttlMs: expect.any(Number),
        cacheScope: "public",
        _meta: { "io.modelcontextprotocol/serverInfo": { name: "com.xvois/sites" } },
      },
    });
  });

  it("offers exactly the four actions", async () => {
    const { result } = await rpc(await modern("tools/list"));
    expect(result).toMatchObject({ resultType: "complete", ttlMs: expect.any(Number), cacheScope: "public" });
    const tools = result?.tools as Array<{ name: string; inputSchema: object; annotations: Record<string, boolean> }>;
    expect(tools.map(({ name, annotations }) => [name, annotations.readOnlyHint, annotations.destructiveHint])).toEqual([
      ["list_sites", true, false],
      ["get_site", true, false],
      ["refresh_site", false, true],
      ["pause_site", false, true],
    ]);
    expect(tools[0]?.inputSchema).toEqual({ type: "object", properties: {}, additionalProperties: false });
    expect(tools[3]?.inputSchema).toMatchObject({ type: "object", required: ["domain"], additionalProperties: false });
  });

  it("runs them, with the same audit entries as the REST API", async () => {
    const { result } = await rpc(await call("pause_site", { domain: "shop.example" }));
    expect(result).toMatchObject({
      resultType: "complete",
      isError: false,
      structuredContent: { domain: "shop.example", state: "paused" },
    });
    expect(JSON.parse(result?.content?.[0]?.text ?? "")).toEqual(result?.structuredContent);
    expect((await rpc(await call("list_sites"))).result?.structuredContent?.sites).toHaveLength(2);
    expect((await rpc(await call("get_site", { domain: "SHOP.example" }))).result?.structuredContent).toMatchObject({ state: "paused" });
    expect((await rpc(await call("refresh_site", { domain: "shop.example" }))).result?.isError).toBe(false);
    expect(await actions()).toEqual([
      "sites.refresh shop.example ok",
      "sites.read shop.example ok",
      "sites.read ok",
      "sites.pause shop.example ok",
    ]);
    const everything = JSON.stringify([result, await rpc(await call("get_site", { domain: "shop.example" }))]);
    for (const secret of [OWNER_EMAIL, PROOF_TOKEN]) expect(everything).not.toContain(secret);
  });

  it("asks for a token of its own, also for the first question", async () => {
    for (const auth of [{}, { cookie: "__Host-session=valid" }, bearer(await tokenFor(API))] as Headers[]) {
      const response = await modern("server/discover", {}, {}, auth);
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`);
    }
  });

  it("answers a missing scope with 403, so that the client can ask for more", async () => {
    const response = await call("pause_site", { domain: "shop.example" }, bearer(await tokenFor(MCP, { scopes: ["sites:read"] })));
    expect(response.status).toBe(403);
    expect(response.headers.get("www-authenticate")).toMatch(/error="insufficient_scope".*scope="sites:pause"/);
    expect(await rpc(response)).toMatchObject({ id: 1, error: { message: expect.any(String) } });
  });

  it("tells the model what went wrong when the site or the arguments are wrong", async () => {
    for (const args of [
      { domain: "other.example" },
      { domain: "none.example" },
      {},
      { domain: 1 },
      { domain: "shop.example", publish: true },
    ]) {
      const response = await call("pause_site", args);
      expect(response.status).toBe(200);
      expect((await rpc(response)).result, JSON.stringify(args)).toMatchObject({ isError: true, content: [{ type: "text" }] });
    }
    expect((await await world.sites.get(signedInAs("budi", world.now).actor, "other.example")).state).toBe("live");
  });

  it.each(["publish_site", "approve_content", "verify_domain", "remove_site", "create_site", "__proto__", "constructor"])(
    "has no tool %s",
    async (name) => {
      expect(await rpc(await call(name, { domain: "shop.example" }))).toMatchObject({ error: { code: -32602 } });
      expect(world.sites.calls).toEqual([]);
    },
  );

  it("compares the headers with the body", async () => {
    const mismatch = async (response: Response) => {
      expect(response.status).toBe(400);
      expect(await rpc(response)).toMatchObject({ error: { code: -32020 } });
    };
    await mismatch(await modern("tools/list", {}, { "mcp-method": "tools/call" }));
    await mismatch(await modern("tools/call", { name: "pause_site", arguments: { domain: "shop.example" } }, { "mcp-name": "list_sites" }));
    await mismatch(await modern("tools/list", {}, { "mcp-protocol-version": "2025-11-25" }));
    await mismatch(await send(message("tools/list", { _meta: META })));
    await mismatch(await send(message("tools/list", { _meta: META }), { "mcp-protocol-version": VERSION }));
    await mismatch(await send(message("tools/list"), { "mcp-protocol-version": VERSION, "mcp-method": "tools/list" }));
    const encoded = `=?base64?${Buffer.from("list_sites").toString("base64")}?=`;
    expect((await modern("tools/call", { name: "list_sites" }, { "mcp-name": encoded })).status).toBe(200);
    expect(await actions()).toEqual(["sites.read ok"]);
  });

  it("names the versions that it knows", async () => {
    const unknown = { ...META, "io.modelcontextprotocol/protocolVersion": "1900-01-01" };
    const response = await send(message("tools/list", { _meta: unknown }), {
      "mcp-protocol-version": "1900-01-01",
      "mcp-method": "tools/list",
    });
    expect(response.status).toBe(400);
    expect((await rpc(response)).error).toMatchObject({
      code: -32022,
      data: { supported: [VERSION, "2025-11-25", "2025-06-18"], requested: "1900-01-01" },
    });
  });

  it("needs the capabilities of the client in every request", async () => {
    const response = await send(message("tools/list", { _meta: { "io.modelcontextprotocol/protocolVersion": VERSION } }), {
      "mcp-protocol-version": VERSION,
      "mcp-method": "tools/list",
    });
    expect(response.status).toBe(400);
    expect((await rpc(response)).error?.code).toBe(-32602);
  });

  it.each([
    ["broken JSON", "{", 400, -32700],
    ["a batch", [{ jsonrpc: "2.0", id: 1, method: "tools/list" }], 400, -32600],
    ["an answer instead of a question", { jsonrpc: "2.0", id: 1, result: {} }, 400, -32600],
    ["an id that is an object", { jsonrpc: "2.0", id: {}, method: "tools/list" }, 400, -32600],
    ["a message that is too large", { jsonrpc: "2.0", id: 1, method: "tools/list", params: { x: "x".repeat(40_000) } }, 413, -32600],
  ])("refuses %s", async (_name, body, status, code) => {
    const response = await send(body);
    expect(response.status).toBe(status);
    expect((await rpc(response)).error?.code).toBe(code);
  });

  it("does not know other methods", async () => {
    const response = await modern("resources/list");
    expect(response.status).toBe(404);
    expect((await rpc(response)).error?.code).toBe(-32601);
    // Removed in this revision.
    expect((await modern("initialize")).status).toBe(404);
  });

  it("accepts a notification without an answer", async () => {
    const response = await send({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(response.status).toBe(202);
    expect(await response.text()).toBe("");
  });

  it("refuses pages of other sites", async () => {
    expect((await modern("tools/list", {}, { origin: "https://evil.example" })).status).toBe(403);
  });

  it("still serves clients of the revisions before, without a session", async () => {
    const hello = async (protocolVersion: string) => rpc(await send(message("initialize", { protocolVersion, capabilities: {} })));
    expect((await hello("2025-06-18")).result).toMatchObject({
      protocolVersion: "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "com.xvois/sites" },
    });
    expect((await hello("2024-11-05")).result?.protocolVersion).toBe("2025-11-25");
    const older = { "mcp-protocol-version": "2025-11-25" };
    expect((await rpc(await send(message("ping"), older))).result).toEqual({});
    const tools = (await rpc(await send(message("tools/list"), older))).result;
    expect(tools?.tools).toHaveLength(4);
    const { result } = await rpc(await send(message("tools/call", { name: "pause_site", arguments: { domain: "shop.example" } }), older));
    expect(result).toMatchObject({ isError: false, structuredContent: { state: "paused" } });
    expect((await send(message("resources/list"), older)).status).toBe(200);
  });

  it("hides a problem of the server", async () => {
    world.sites.list = async () => {
      throw new Error("database password");
    };
    const response = await call("list_sites");
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(text).toContain("-32603");
    expect(text).not.toContain("password");
  });
});
