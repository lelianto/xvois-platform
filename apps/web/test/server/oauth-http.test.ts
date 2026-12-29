import { beforeEach, describe, expect, it } from "vitest";
import { authorizationServerMetadata, protectedResourceMetadata } from "../../lib/server/oauth-http.js";
import {
  API,
  authorizeQuery,
  CHALLENGE,
  CLIENT_ID,
  createWorld,
  form,
  fromPage,
  MCP,
  ORIGIN,
  OWNER_EMAIL,
  REDIRECT,
  signedInAs,
  VERIFIER,
  type World,
} from "./agent-access-fixture.js";

let world: World;
beforeEach(() => {
  world = createWorld();
});

type Json = Record<string, unknown> & { error?: { code: string; message: string; problem?: string; redirectTo?: string } };
const json = async (response: Response) => (await response.json()) as Json;
const ask = (changes?: Parameters<typeof authorizeQuery>[0]) =>
  world.oauth.request(fromPage(`/api/oauth/request?${authorizeQuery(changes)}`));
const decide = (body: object = {}, query = authorizeQuery()) =>
  world.oauth.decision(
    fromPage("/api/oauth/decision", "POST", { query, approve: true, scopes: ["sites:read"], domains: ["shop.example"], ...body }),
  );
const token = (fields: Record<string, string>, headers?: Record<string, string>) =>
  world.oauth.token(form("/oauth/token", fields, headers));

async function codeFor(query = authorizeQuery(), body: object = {}): Promise<string> {
  const { redirectTo } = await json(await decide(body, query));
  return new URL(redirectTo as string).searchParams.get("code") ?? "";
}
const codeFields = (code: string, changes: Record<string, string> = {}) => ({
  grant_type: "authorization_code",
  client_id: CLIENT_ID,
  code,
  code_verifier: VERIFIER,
  redirect_uri: REDIRECT,
  resource: MCP,
  ...changes,
});

describe("metadata", () => {
  it("describes the authorization server as RFC 8414 and the MCP specification ask", () => {
    expect(authorizationServerMetadata(ORIGIN)).toEqual({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/oauth/authorize`,
      token_endpoint: `${ORIGIN}/oauth/token`,
      revocation_endpoint: `${ORIGIN}/oauth/revoke`,
      scopes_supported: ["sites:read", "sites:refresh", "sites:pause"],
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token", "client_credentials"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_basic", "client_secret_post"],
      revocation_endpoint_auth_methods_supported: ["none", "client_secret_basic", "client_secret_post"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
      protected_resources: [MCP, API],
    });
  });

  it("describes each resource at its own address, and the MCP server at the root", async () => {
    for (const [path, resource] of [
      [["mcp"], MCP],
      [["api", "v1"], API],
      [undefined, MCP],
    ] as const) {
      const response = protectedResourceMetadata(ORIGIN, path);
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
      expect(await response.json()).toMatchObject({ resource, authorization_servers: [ORIGIN], bearer_methods_supported: ["header"] });
    }
    expect(protectedResourceMetadata(ORIGIN, ["other"]).status).toBe(404);
  });
});

describe("GET /api/oauth/request", () => {
  it("tells the person who asks, for what, and where the answer goes", async () => {
    const response = await ask();
    expect(response.status).toBe(200);
    expect(await json(response)).toEqual({
      client: { id: CLIENT_ID, name: "Assistant", host: "assistant.example", uri: "https://assistant.example/" },
      scopes: [
        { scope: "sites:read", text: expect.stringMatching(/^See .+\.$/) },
        { scope: "sites:pause", text: expect.stringMatching(/^Take .+\.$/) },
      ],
      redirectHost: "assistant.example",
      sites: [
        { domain: "shop.example", name: "Shop shop.example" },
        { domain: "blog.example", name: "Shop blog.example" },
      ],
    });
  });

  it("asks for reading only when the client names no scope", async () => {
    expect(await json(await ask({ scope: undefined }))).toMatchObject({ scopes: [{ scope: "sites:read" }] });
  });

  it("needs a session, and does not contact the client without one", async () => {
    world.session = undefined;
    expect((await ask()).status).toBe(401);
    expect(world.fetched).toEqual([]);
  });

  it.each([
    ["a client that is not an address", { client_id: "agent_1" }, "CLIENT_INVALID"],
    ["a client at a private address", { client_id: "https://intranet.example/client.json" }, "CLIENT_INVALID"],
    ["a client at a metadata service", { client_id: "https://169.254.169.254/client.json" }, "CLIENT_INVALID"],
    ["no client", { client_id: undefined }, "CLIENT_INVALID"],
    ["another redirect address", { redirect_uri: "https://evil.example/callback" }, "REDIRECT_INVALID"],
    ["a longer redirect address", { redirect_uri: `${REDIRECT}/x` }, "REDIRECT_INVALID"],
    ["no redirect address", { redirect_uri: undefined }, "REDIRECT_INVALID"],
  ])("never redirects for %s", async (_name, changes, problem) => {
    for (const response of [
      await ask(changes),
      await decide({}, authorizeQuery(changes)),
      await decide({ approve: false }, authorizeQuery(changes)),
    ]) {
      expect(response.status).toBe(422);
      expect(response.headers.get("location")).toBeNull();
      const { error } = await json(response);
      expect(error).toMatchObject({ code: "VALIDATION_FAILED", problem });
      expect(error?.redirectTo).toBeUndefined();
    }
    expect(world.fetched.every((url) => url === CLIENT_ID)).toBe(true);
    expect(await world.delegation.list("ana")).toEqual([]);
  });

  it.each([
    ["no PKCE", { code_challenge: undefined, code_challenge_method: undefined }, "invalid_request"],
    ["plain PKCE", { code_challenge_method: "plain" }, "invalid_request"],
    ["PKCE without a method, which means plain", { code_challenge_method: undefined }, "invalid_request"],
    ["a broken challenge", { code_challenge: "abc" }, "invalid_request"],
    ["the implicit flow", { response_type: "token" }, "unsupported_response_type"],
    ["no response type", { response_type: undefined }, "invalid_request"],
    ["an answer in the fragment", { response_mode: "fragment" }, "invalid_request"],
    ["an unknown scope", { scope: "sites:read sites:publish" }, "invalid_scope"],
    ["no resource", { resource: undefined }, "invalid_target"],
    ["a resource of somebody else", { resource: "https://evil.example/mcp" }, "invalid_target"],
    ["a resource with a slash at the end", { resource: `${MCP}/` }, "invalid_target"],
  ])("refuses %s, and says so to the client through its checked address", async (_name, changes, code) => {
    for (const response of [await ask(changes), await decide({}, authorizeQuery(changes))]) {
      expect(response.status).toBe(422);
      const { error } = await json(response);
      expect(error?.problem).toBe(code.toUpperCase());
      const back = new URL(error?.redirectTo ?? "");
      expect(back.origin + back.pathname).toBe(REDIRECT);
      expect(Object.fromEntries(back.searchParams)).toMatchObject({ error: code, state: "st&te", iss: ORIGIN });
      expect(back.searchParams.has("code")).toBe(false);
    }
  });

  it("refuses a field that is there twice", async () => {
    const twice = (field: string) => world.oauth.request(fromPage(`/api/oauth/request?${authorizeQuery()}&${field}`));
    expect((await json(await twice("client_id=https%3A%2F%2Fevil.example%2Fc.json"))).error?.problem).toBe("CLIENT_INVALID");
    expect((await json(await twice(`redirect_uri=${encodeURIComponent(REDIRECT)}`))).error?.problem).toBe("REDIRECT_INVALID");
    expect((await json(await twice("scope=sites%3Aread"))).error?.problem).toBe("INVALID_REQUEST");
    expect((await json(await twice(`resource=${encodeURIComponent(API)}`))).error?.problem).toBe("INVALID_TARGET");
  });

  it("limits how often one person can make XVOIS read documents", async () => {
    let last = 200;
    for (let i = 0; i < 31; i += 1) last = (await ask()).status;
    expect(last).toBe(429);
    expect(world.fetched).toHaveLength(30);
  });
});

describe("POST /api/oauth/decision", () => {
  it("sends the code back with the state and the issuer", async () => {
    const response = await decide();
    expect(response.status).toBe(200);
    const url = new URL((await json(response)).redirectTo as string);
    expect(url.origin + url.pathname).toBe(REDIRECT);
    expect([...url.searchParams.keys()].sort()).toEqual(["code", "iss", "state"]);
    expect(url.searchParams.get("iss")).toBe(ORIGIN);
    expect(url.searchParams.get("state")).toBe("st&te");
  });

  it("keeps the query of a registered address, and any port on this computer", async () => {
    world.document.redirect_uris = [`${REDIRECT}?app=1`, "http://127.0.0.1/callback"];
    const first = await json(await decide({}, authorizeQuery({ redirect_uri: `${REDIRECT}?app=1` })));
    expect(first.redirectTo).toMatch(/^https:\/\/assistant\.example\/callback\?app=1&code=xvc_/);
    const second = await json(await decide({}, authorizeQuery({ redirect_uri: "http://127.0.0.1:51234/callback" })));
    expect(second.redirectTo).toMatch(/^http:\/\/127\.0\.0\.1:51234\/callback\?code=xvc_/);
  });

  it("tells the client when the person refuses, without a fresh sign-in", async () => {
    world.session = signedInAs("ana", world.now - 3_600_000);
    const { redirectTo } = await json(await decide({ approve: false, scopes: [], domains: [] }));
    expect(Object.fromEntries(new URL(redirectTo as string).searchParams)).toMatchObject({
      error: "access_denied",
      state: "st&te",
      iss: ORIGIN,
    });
    expect(await world.delegation.list("ana")).toEqual([]);
    expect((await world.audit.list("ana"))[0]).toMatchObject({ action: "grant.declined", detail: CLIENT_ID });
  });

  it("needs a fresh sign-in to say yes", async () => {
    world.session = signedInAs("ana", world.now - 11 * 60_000);
    const response = await decide();
    expect(response.status).toBe(403);
    expect((await json(response)).error?.code).toBe("STEP_UP_REQUIRED");
  });

  it("gives nothing that the client did not ask for, and no site of somebody else", async () => {
    expect((await decide({ scopes: ["sites:read", "sites:refresh"] })).status).toBe(400);
    expect((await decide({ scopes: [] })).status).toBe(400);
    expect((await decide({ domains: ["shop.example", "other.example"] })).status).toBe(400);
    expect((await decide({ domains: [] })).status).toBe(400);
  });

  it("comes only from a page of XVOIS", async () => {
    const request = fromPage("/api/oauth/decision", "POST", {
      query: authorizeQuery(),
      approve: true,
      scopes: ["sites:read"],
      domains: "all",
    });
    request.headers.set("origin", "https://evil.example");
    expect((await world.oauth.decision(request)).status).toBe(403);
  });
});

describe("POST /oauth/token", () => {
  it("gives tokens that no cache keeps, to any origin", async () => {
    const response = await token(codeFields(await codeFor()));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    const body = await json(response);
    expect(body).toEqual({
      access_token: expect.stringMatching(/^xva_/),
      token_type: "Bearer",
      expires_in: 900,
      scope: "sites:read",
      refresh_token: expect.stringMatching(/^xvr_/),
    });
    const next = await json(
      await token({ grant_type: "refresh_token", client_id: CLIENT_ID, refresh_token: body.refresh_token as string }),
    );
    expect(next).toMatchObject({ scope: "sites:read", refresh_token: expect.not.stringMatching(`^${body.refresh_token}$`) });
  });

  it.each([
    ["a code of another client", { client_id: "https://evil.example/client.json" }, "invalid_grant"],
    ["a wrong verifier", { code_verifier: "x".repeat(43) }, "invalid_grant"],
    ["the challenge as verifier", { code_verifier: CHALLENGE }, "invalid_grant"],
    ["no verifier", { code_verifier: "" }, "invalid_request"],
    ["another redirect address", { redirect_uri: "https://evil.example/callback" }, "invalid_grant"],
    ["another resource", { resource: API }, "invalid_target"],
    ["no code", { code: "" }, "invalid_request"],
    ["no client", { client_id: "" }, "invalid_client"],
    ["an unknown grant type", { grant_type: "password" }, "unsupported_grant_type"],
    ["no grant type", { grant_type: "" }, "invalid_request"],
  ])("refuses %s in the format of OAuth", async (_name, changes: Record<string, string>, error) => {
    const response = await token(codeFields(await codeFor(), changes));
    expect(response.status).toBe(error === "invalid_client" ? 401 : 400);
    expect(await response.json()).toEqual({ error, error_description: expect.any(String) });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("refuses a code the second time and ends what the first one gave", async () => {
    const fields = codeFields(await codeFor());
    expect((await token(fields)).status).toBe(200);
    expect(await json(await token(fields))).toMatchObject({ error: "invalid_grant" });
    expect(await world.delegation.list("ana")).toEqual([]);
  });

  it("refuses more scope at refresh", async () => {
    const { refresh_token } = await json(await token(codeFields(await codeFor())));
    const fields = {
      grant_type: "refresh_token",
      client_id: CLIENT_ID,
      refresh_token: refresh_token as string,
      scope: "sites:read sites:pause",
    };
    expect(await json(await token(fields))).toMatchObject({ error: "invalid_scope" });
  });

  it("refuses a repeated field, a form that is too large and anything that is not a form", async () => {
    const fields = new URLSearchParams(codeFields(await codeFor())).toString();
    const send = (body: string, headers?: Record<string, string>) => world.oauth.token(form("/oauth/token", body, headers));
    expect(await json(await send(`${fields}&client_id=x`))).toMatchObject({ error: "invalid_request" });
    expect((await send(`${fields}&x=${"x".repeat(40_000)}`)).status).toBe(413);
    expect(await json(await send(fields, { "content-type": "application/json" }))).toMatchObject({ error: "invalid_request" });
  });

  it("slows a client down", async () => {
    world = createWorld({ perClient: 1 });
    await token({ grant_type: "x" });
    const slowed = await token({ grant_type: "x" });
    expect(slowed.status).toBe(429);
    expect(Number(slowed.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("hides a problem of the server", async () => {
    world.delegation.exchangeCode = async () => {
      throw new Error("database password");
    };
    const response = await token(codeFields("xvc_x"));
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("password");
    expect(world.errors).toHaveLength(1);
  });
});

describe("agents that a person adds", () => {
  const add = (body: object = {}) =>
    world.oauth.grants.addAgent(
      fromPage("/api/grants/agents", "POST", { name: "Nightly", scopes: ["sites:read"], domains: ["shop.example"], ...body }),
    );
  const basic = (id: string, secret: string) => ({
    authorization: `Basic ${Buffer.from(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`).toString("base64")}`,
  });
  const login = { grant_type: "client_credentials", resource: API };

  it("sign in with their secret in the header or in the form", async () => {
    const { clientId, clientSecret, grant } = (await json(await add())) as unknown as {
      clientId: string;
      clientSecret: string;
      grant: object;
    };
    expect(grant).toMatchObject({ client: { id: clientId, name: "Nightly", kind: "agent" }, domains: ["shop.example"] });
    const byHeader = await json(await token(login, basic(clientId, clientSecret)));
    expect(byHeader).toMatchObject({ token_type: "Bearer", scope: "sites:read" });
    expect(byHeader.refresh_token).toBeUndefined();
    expect((await token({ ...login, client_id: clientId, client_secret: clientSecret })).status).toBe(200);
    const listed = await world.oauth.grants.list(fromPage("/api/grants"));
    expect(await listed.text()).not.toContain(clientSecret);
  });

  it("are refused with a wrong secret, two ways at once or an unreadable header", async () => {
    const { clientId, clientSecret } = (await json(await add())) as unknown as { clientId: string; clientSecret: string };
    const wrong = await token(login, basic(clientId, "wrong"));
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get("www-authenticate")).toMatch(/^Basic /);
    expect(await wrong.json()).toMatchObject({ error: "invalid_client" });
    expect(await json(await token({ ...login, client_secret: clientSecret }, basic(clientId, clientSecret)))).toMatchObject({
      error: "invalid_request",
    });
    expect(await json(await token({ ...login, client_id: "other" }, basic(clientId, clientSecret)))).toMatchObject({
      error: "invalid_request",
    });
    for (const authorization of ["Basic %%%", "Basic YWJj", "Bearer x", `Basic ${Buffer.from("%E0%A4%A:x").toString("base64")}`]) {
      expect((await token(login, { authorization })).status, authorization).toBe(401);
    }
  });

  it("need a fresh sign-in, a name and own sites", async () => {
    expect((await add({ name: " \u200b " })).status).toBe(400);
    expect((await add({ domains: ["other.example"] })).status).toBe(400);
    expect((await add({ scopes: ["sites:publish"] })).status).toBe(400);
    expect((await add({ admin: true })).status).toBe(400);
    world.session = signedInAs("ana", world.now - 11 * 60_000);
    expect((await json(await add())).error?.code).toBe("STEP_UP_REQUIRED");
  });

  it("get a new secret or lose their access, by their own person only", async () => {
    const { clientId, clientSecret, grant } = (await json(await add())) as unknown as {
      clientId: string;
      clientSecret: string;
      grant: { id: string };
    };
    const rotate = () => world.oauth.grants.rotate(fromPage(`/api/grants/${grant.id}/rotate`, "POST", {}), grant.id);
    const remove = () => world.oauth.grants.revoke(fromPage(`/api/grants/${grant.id}`, "DELETE"), grant.id);
    world.session = signedInAs("budi", world.now);
    expect((await rotate()).status).toBe(404);
    expect((await remove()).status).toBe(404);
    world.session = signedInAs("ana", world.now);
    const { clientSecret: next } = (await json(await rotate())) as unknown as { clientSecret: string };
    expect((await token(login, basic(clientId, clientSecret))).status).toBe(401);
    expect((await token(login, basic(clientId, next))).status).toBe(200);
    world.session = signedInAs("ana", world.now - 3_600_000);
    expect((await rotate()).status).toBe(403);
    expect(await json(await remove())).toEqual({ revoked: true });
    expect((await token(login, basic(clientId, next))).status).toBe(401);
    expect(await json(await world.oauth.grants.list(fromPage("/api/grants")))).toEqual({ grants: [] });
  });

  it("cannot reach the routes of people with a token", async () => {
    const { clientId, clientSecret } = (await json(await add())) as unknown as { clientId: string; clientSecret: string };
    const { access_token } = await json(await token(login, basic(clientId, clientSecret)));
    world.session = undefined;
    const as = (request: Request) => {
      request.headers.set("authorization", `Bearer ${access_token}`);
      return request;
    };
    const { grants, request, decision } = world.oauth;
    const answers = await Promise.all([
      grants.list(as(fromPage("/api/grants"))),
      grants.addAgent(as(fromPage("/api/grants/agents", "POST", { name: "B", scopes: ["sites:read"], domains: "all" }))),
      grants.rotate(as(fromPage("/api/grants/x/rotate", "POST", {})), "x"),
      grants.revoke(as(fromPage("/api/grants/x", "DELETE")), "x"),
      request(as(fromPage(`/api/oauth/request?${authorizeQuery()}`))),
      decision(
        as(fromPage("/api/oauth/decision", "POST", { query: authorizeQuery(), approve: true, scopes: ["sites:read"], domains: "all" })),
      ),
    ]);
    expect(answers.map(({ status }) => status)).toEqual([401, 401, 401, 401, 401, 401]);
  });
});

describe("POST /oauth/revoke", () => {
  it("ends a grant, and answers the same for a token that nobody knows", async () => {
    const { access_token, refresh_token } = await json(await token(codeFields(await codeFor())));
    const end = (fields: Record<string, string>) => world.oauth.revoke(form("/oauth/revoke", { client_id: CLIENT_ID, ...fields }));
    expect((await end({ token: "unknown" })).status).toBe(200);
    expect((await end({})).status).toBe(400);
    expect((await end({ token: refresh_token as string, client_id: "https://evil.example/c.json" })).status).toBe(400);
    expect((await end({ token: refresh_token as string, token_type_hint: "access_token" })).status).toBe(200);
    await expect(world.delegation.read({ headers: new Headers({ authorization: `Bearer ${access_token}` }) }, MCP)).rejects.toMatchObject({
      code: "UNAUTHENTICATED",
    });
    expect((await world.audit.list("ana"))[0]).toMatchObject({ action: "grant.revoked", detail: "ENDED_BY_CLIENT" });
  });
});

it("never puts the email of the owner, a code or a token into the audit log", async () => {
  const code = await codeFor();
  const tokens = await json(await token(codeFields(code)));
  const log = JSON.stringify(await world.audit.list("ana"));
  for (const value of [OWNER_EMAIL, code, tokens.access_token, tokens.refresh_token]) expect(log).not.toContain(value);
});
