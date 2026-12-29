import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { agentResources, clientDocumentsFromEnv, createAuditLog, createDelegation } from "@xvois/identity";
import { MemoryStore } from "@xvois/store";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as serverMetadata } from "../../app/.well-known/oauth-authorization-server/route.js";
import { GET as resourceMetadata } from "../../app/.well-known/oauth-protected-resource/[[...path]]/route.js";
import { GET as listGrants } from "../../app/api/grants/route.js";
import { GET as listSites } from "../../app/api/v1/sites/route.js";
import { POST as mcpRoute } from "../../app/mcp/route.js";
import { POST as tokenRoute } from "../../app/oauth/token/route.js";
import { createAgentApi } from "../../lib/server/agent-api.js";
import { createApi } from "../../lib/server/api.js";
import { createOauthHttp } from "../../lib/server/oauth-http.js";
import { CHALLENGE, createFakeSites, signedInAs, VERIFIER } from "./agent-access-fixture.js";

const LOCAL = "http://127.0.0.1:3999";
let client: Server;
let clientOrigin: string;

/** A client on this computer that serves its own document, as a desktop assistant under test would. */
beforeAll(async () => {
  client = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        client_id: `${clientOrigin}/client.json`,
        client_name: "Local assistant",
        redirect_uris: ["http://127.0.0.1/callback"],
        grant_types: ["authorization_code", "refresh_token"],
      }),
    );
  });
  await new Promise<void>((done) => client.listen(0, "127.0.0.1", done));
  clientOrigin = `http://127.0.0.1:${(client.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((done) => client.close(done)));

it("runs the whole way of a local client: consent, code, token, pause, refresh, end", async () => {
  const store = new MemoryStore();
  const audit = createAuditLog({ store });
  const [mcp] = agentResources(LOCAL);
  const delegation = createDelegation({ store, audit, resources: agentResources(LOCAL) });
  const sites = createFakeSites({ "shop.example": { accountId: "ana", state: "live", reads: 0 } });
  const sessions = { read: async () => signedInAs("ana", Date.now()) };
  const clients = clientDocumentsFromEnv(LOCAL, { XVOIS_OAUTH_LOCAL_CLIENTS: "1" });
  const shared = { publicUrl: LOCAL, sites, audit };
  const oauth = createOauthHttp({ ...shared, delegation, clients, api: createApi({ publicUrl: LOCAL, sessions }) });
  const agent = createAgentApi({ ...shared, tokens: delegation });

  const clientId = `${clientOrigin}/client.json`;
  const redirectUri = "http://127.0.0.1:51999/callback";
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    resource: mcp,
    scope: "sites:read sites:pause",
    state: "s1",
  }).toString();
  const asked = (await (await oauth.request(new Request(`${LOCAL}/api/oauth/request?${query}`))).json()) as object;
  expect(asked).toMatchObject({ client: { name: "Local assistant" }, redirectHost: "127.0.0.1:51999" });

  const decision = await oauth.decision(
    new Request(`${LOCAL}/api/oauth/decision`, {
      method: "POST",
      headers: { origin: LOCAL, "content-type": "application/json" },
      body: JSON.stringify({ query, approve: true, scopes: ["sites:read", "sites:pause"], domains: ["shop.example"] }),
    }),
  );
  const back = new URL(((await decision.json()) as { redirectTo: string }).redirectTo);
  expect(back.origin).toBe("http://127.0.0.1:51999");
  expect(back.searchParams.get("iss")).toBe(LOCAL);

  const post = (fields: Record<string, string>) =>
    new Request(`${LOCAL}/oauth/token`, { method: "POST", body: new URLSearchParams({ client_id: clientId, ...fields }) });
  type Tokens = { access_token: string; refresh_token: string };
  const code = back.searchParams.get("code") ?? "";
  const first = (await (
    await oauth.token(post({ grant_type: "authorization_code", code, code_verifier: VERIFIER, resource: mcp }))
  ).json()) as Tokens;
  const second = (await (await oauth.token(post({ grant_type: "refresh_token", refresh_token: first.refresh_token }))).json()) as Tokens;

  const pause = () =>
    agent.mcp(
      new Request(mcp, {
        method: "POST",
        headers: { authorization: `Bearer ${second.access_token}`, "mcp-protocol-version": "2025-11-25" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "pause_site", arguments: { domain: "shop.example" } },
        }),
      }),
    );
  expect(await (await pause()).json()).toMatchObject({ result: { structuredContent: { state: "paused" } } });
  expect((await oauth.revoke(post({ token: second.refresh_token }))).status).toBe(200);
  expect((await pause()).status).toBe(401);
});

describe("route files", () => {
  const context = (path?: string[]) => ({ params: Promise.resolve({ path }) });

  it("lead a client from the refused request to the token endpoint", async () => {
    const refused = await mcpRoute(new Request("https://xvois.com/mcp", { method: "POST", body: "{}" }));
    expect(refused.status).toBe(401);
    expect(refused.headers.get("www-authenticate")).toContain("https://xvois.com/.well-known/oauth-protected-resource/mcp");
    const resource = (await (await resourceMetadata(new Request("https://xvois.com/"), context(["mcp"]))).json()) as Record<
      string,
      unknown
    >;
    expect(resource).toMatchObject({ resource: "https://xvois.com/mcp", authorization_servers: ["https://xvois.com"] });
    expect(await (await serverMetadata()).json()).toMatchObject({
      issuer: "https://xvois.com",
      token_endpoint: "https://xvois.com/oauth/token",
    });
    const token = await tokenRoute(new Request("https://xvois.com/oauth/token", { method: "POST", body: new URLSearchParams({}) }));
    expect(await token.json()).toMatchObject({ error: "invalid_request" });
  });

  it("use the shared platform", async () => {
    expect((await listSites(new Request("https://xvois.com/api/v1/sites"))).status).toBe(401);
    // Without sign-in connected this is a server problem, never an open door.
    expect((await listGrants(new Request("https://xvois.com/api/grants"))).status).toBeGreaterThanOrEqual(401);
  });
});
