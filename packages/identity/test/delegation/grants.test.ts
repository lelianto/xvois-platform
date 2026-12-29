import { createHash } from "node:crypto";
import { MemoryStore } from "@xvois/store";
import { beforeEach, describe, expect, it } from "vitest";
import {
  ACCESS_TOKEN_MS,
  type AgentActor,
  type AuditLog,
  createAuditLog,
  createDelegation,
  type Delegation,
  GRANT_MS,
  type HumanActor,
  MAX_ACTIVE_TOKENS,
  REFRESH_RETRY_MS,
} from "../../src/index.js";

const MCP = "https://xvois.com/mcp";
const API = "https://xvois.com/api/v1";
const REDIRECT = "https://assistant.example/callback";
const CLIENT = { id: "https://assistant.example/client.json", name: "Assistant", refresh: true };
const VERIFIER = "v".repeat(43);
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const START = Date.parse("2026-12-24T08:00:00.000Z");

let now: number;
let store: MemoryStore;
let audit: AuditLog;
let delegation: Delegation;

const human = (accountId = "ana"): HumanActor => ({ kind: "human", accountId, sessionId: "s", authenticatedAt: now });
const bearer = (token: string) => ({ headers: new Headers({ authorization: `Bearer ${token}` }) });
const oauthError = (code: string) => expect.objectContaining({ name: "OAuthError", code });
const denied = expect.objectContaining({ code: "UNAUTHENTICATED" });

beforeEach(() => {
  now = START;
  store = new MemoryStore();
  // Entries of one moment have no order, so each gets its own.
  let entries = 0;
  audit = createAuditLog({ store, now: () => now + entries++ });
  delegation = createDelegation({ store, audit, resources: [MCP, API], now: () => now });
});

function approve(changes: Partial<Parameters<Delegation["approve"]>[1]> = {}, actor = human()) {
  return delegation.approve(actor, {
    client: CLIENT,
    redirectUri: REDIRECT,
    challenge: CHALLENGE,
    resource: MCP,
    scopes: ["sites:read", "sites:pause"],
    domains: ["shop.example"],
    ...changes,
  });
}
const exchange = (code: string, changes: object = {}) =>
  delegation.exchangeCode({ clientId: CLIENT.id, code, verifier: VERIFIER, redirectUri: REDIRECT, resource: MCP, ...changes });
const refresh = (token: string | undefined, changes: object = {}) =>
  delegation.refresh({ clientId: CLIENT.id, token: token ?? "", ...changes });
const connect = async (changes: Parameters<typeof approve>[0] = {}) => exchange((await approve(changes)).code);

describe("codes", () => {
  it("turns an approval into a token that carries exactly what the person allowed", async () => {
    const { code, grantId } = await approve();
    const tokens = await exchange(code);
    expect(tokens).toMatchObject({ expiresIn: 900, scopes: ["sites:read", "sites:pause"] });
    const actor: AgentActor = {
      kind: "agent",
      accountId: "ana",
      clientId: CLIENT.id,
      grantId,
      scopes: ["sites:read", "sites:pause"],
      domains: ["shop.example"],
    };
    expect(await delegation.read(bearer(tokens.accessToken), MCP)).toEqual(actor);
  });

  it("stores no code, token or secret in a readable form", async () => {
    const { code } = await approve();
    const tokens = await exchange(code);
    const agent = await delegation.registerAgent(human(), { name: "Nightly", scopes: ["sites:read"], domains: "all" });
    const everything = JSON.stringify([await store.list("agent_grants"), await audit.list("ana")]);
    for (const value of [code, tokens.accessToken, tokens.refreshToken ?? "", agent.clientSecret]) {
      for (const part of value.split(".").slice(1)) {
        expect(part).toHaveLength(43);
        expect(everything).not.toContain(part);
      }
    }
  });

  it("ends the whole grant when a code is used twice", async () => {
    const { code } = await approve();
    const { accessToken, refreshToken } = await exchange(code);
    await expect(exchange(code)).rejects.toEqual(oauthError("invalid_grant"));
    await expect(delegation.read(bearer(accessToken), MCP)).rejects.toEqual(denied);
    await expect(refresh(refreshToken)).rejects.toEqual(oauthError("invalid_grant"));
    expect((await audit.list("ana"))[0]).toMatchObject({ action: "grant.revoked", detail: "CODE_REUSED" });
  });

  it("gives tokens to only one of two requests that race with one code", async () => {
    const { code } = await approve();
    const results = await Promise.allSettled([exchange(code), exchange(code)]);
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
  });

  it.each([
    ["another client", { clientId: "https://evil.example/client.json" }],
    ["a wrong verifier", { verifier: "w".repeat(43) }],
    ["the challenge as the verifier, as plain PKCE would send it", { verifier: CHALLENGE }],
    ["another redirect address", { redirectUri: "https://assistant.example/callback/" }],
  ])("refuses a code from %s, and the real client can still use it", async (_name, changes) => {
    const { code } = await approve();
    await expect(exchange(code, changes)).rejects.toEqual(oauthError("invalid_grant"));
    await expect(exchange(code)).resolves.toBeDefined();
    // A stolen code that was used already must not let a stranger end the grant.
    await expect(exchange(code, changes)).rejects.toEqual(oauthError("invalid_grant"));
    expect(await delegation.list("ana")).toHaveLength(1);
  });

  it("refuses a missing or malformed verifier", async () => {
    const { code } = await approve();
    for (const verifier of [undefined, "", "short", `${"v".repeat(42)} `, "v".repeat(129)]) {
      await expect(exchange(code, { verifier })).rejects.toEqual(oauthError("invalid_request"));
    }
  });

  it("refuses another resource than the approved one", async () => {
    await expect(exchange((await approve()).code, { resource: API })).rejects.toEqual(oauthError("invalid_target"));
  });

  it("works for 60 seconds, and an unused approval is no grant", async () => {
    const { code } = await approve();
    expect(await delegation.list("ana")).toEqual([]);
    now += 60_000;
    await expect(exchange(code)).rejects.toEqual(oauthError("invalid_grant"));
    const second = await approve();
    now += 59_999;
    await expect(exchange(second.code)).resolves.toBeDefined();
  });

  it.each(["", "x", "xvc_1.2", `xvc_${"0".repeat(32)}.${"A".repeat(43)}`, "../x"])("refuses the made-up code %j", async (code) => {
    await expect(exchange(code)).rejects.toEqual(oauthError("invalid_grant"));
  });
});

describe("approving", () => {
  it("needs a person who signed in a moment ago", async () => {
    const old = { ...human(), authenticatedAt: now - 11 * 60_000 };
    await expect(approve({}, old)).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
    await expect(delegation.registerAgent(old, { name: "A", scopes: ["sites:read"], domains: "all" })).rejects.toMatchObject({
      code: "STEP_UP_REQUIRED",
    });
  });

  it("is impossible for an agent, whatever it holds", async () => {
    const { accessToken } = await connect({ domains: "all", scopes: ["sites:read", "sites:refresh", "sites:pause"] });
    const agent = (await delegation.read(bearer(accessToken), MCP)) as unknown as HumanActor;
    const [grant] = await delegation.list("ana");
    const id = grant?.id ?? "";
    const forbidden = { code: "FORBIDDEN" };
    await expect(approve({}, agent)).rejects.toMatchObject(forbidden);
    await expect(delegation.registerAgent(agent, { name: "A", scopes: ["sites:read"], domains: "all" })).rejects.toMatchObject(forbidden);
    await expect(delegation.rotateSecret(agent, id)).rejects.toMatchObject(forbidden);
    await expect(delegation.revoke(agent, id)).rejects.toMatchObject(forbidden);
    expect(await delegation.list("ana")).toHaveLength(1);
  });

  it("refuses rights that do not exist, and a grant for nothing", async () => {
    const invalid = { code: "VALIDATION_FAILED" };
    await expect(approve({ scopes: [] })).rejects.toMatchObject(invalid);
    await expect(approve({ scopes: ["sites:publish" as "sites:read"] })).rejects.toMatchObject(invalid);
    await expect(approve({ domains: [] })).rejects.toMatchObject(invalid);
    await expect(approve({ resource: "https://evil.example/mcp" })).rejects.toMatchObject(invalid);
    await expect(approve({ challenge: "short" })).rejects.toMatchObject(invalid);
  });
});

describe("access tokens", () => {
  it("work for 15 minutes, only at their own resource", async () => {
    const { accessToken } = await connect();
    await expect(delegation.read(bearer(accessToken), API)).rejects.toEqual(denied);
    now += ACCESS_TOKEN_MS - 1;
    await expect(delegation.read(bearer(accessToken), MCP)).resolves.toBeDefined();
    now += 1;
    await expect(delegation.read(bearer(accessToken), MCP)).rejects.toEqual(denied);
  });

  it("say whether there was a token at all, so that the answer can name the right problem", async () => {
    const read = (headers: Record<string, string>) => delegation.read({ headers: new Headers(headers) }, MCP);
    await expect(read({})).rejects.toMatchObject({ details: { problem: "TOKEN_MISSING" } });
    await expect(read({ cookie: "__Host-session=abc" })).rejects.toMatchObject({ details: { problem: "TOKEN_MISSING" } });
    await expect(read({ authorization: "Bearer nope" })).rejects.toMatchObject({ details: { problem: "TOKEN_INVALID" } });
    await expect(read({ authorization: "Basic YTpi" })).rejects.toMatchObject({ details: { problem: "TOKEN_INVALID" } });
  });

  it("cannot be replaced by a code or a refresh token", async () => {
    const { code } = await approve();
    await expect(delegation.read(bearer(code), MCP)).rejects.toEqual(denied);
    const { refreshToken } = await exchange(code);
    await expect(delegation.read(bearer(refreshToken ?? ""), MCP)).rejects.toEqual(denied);
  });

  it("are recorded once a minute when they are refused for a known grant", async () => {
    const { accessToken } = await connect();
    const refused = async () => (await audit.list("ana")).filter(({ result }) => result === "refused");
    for (let i = 0; i < 3; i += 1) await expect(delegation.read(bearer(accessToken), API)).rejects.toEqual(denied);
    expect(await refused()).toMatchObject([{ action: "grant.token", detail: "WRONG_RESOURCE", actor: { kind: "agent" } }]);
    now += 60_000;
    await expect(delegation.read(bearer(accessToken), API)).rejects.toEqual(denied);
    expect(await refused()).toHaveLength(2);
  });

  it("never write when they are read, because the last use is known from the last token", async () => {
    const { accessToken } = await connect();
    let writes = 0;
    const transaction = store.transaction.bind(store);
    store.transaction = (work) => {
      writes += 1;
      return transaction(work);
    };
    for (let i = 0; i < 5; i += 1) await delegation.read(bearer(accessToken), MCP);
    expect(writes).toBe(0);
    expect((await delegation.list("ana"))[0]?.lastUsedAt).toBe(new Date(START).toISOString());
  });
});

describe("refresh tokens", () => {
  it("rotate, and the new pair keeps the rights", async () => {
    const first = await connect();
    const second = await refresh(first.refreshToken);
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(second.scopes).toEqual(first.scopes);
    const third = await refresh(second.refreshToken);
    await expect(delegation.read(bearer(third.accessToken), MCP)).resolves.toMatchObject({ domains: ["shop.example"] });
  });

  it("end the whole grant when an old one is used after the time for a retry", async () => {
    const first = await connect();
    const second = await refresh(first.refreshToken);
    now += REFRESH_RETRY_MS;
    await expect(refresh(first.refreshToken)).rejects.toEqual(oauthError("invalid_grant"));
    await expect(refresh(second.refreshToken)).rejects.toEqual(oauthError("invalid_grant"));
    await expect(delegation.read(bearer(second.accessToken), MCP)).rejects.toEqual(denied);
    expect(await delegation.list("ana")).toEqual([]);
    expect((await audit.list("ana"))[0]).toMatchObject({ action: "grant.revoked", detail: "REFRESH_TOKEN_REUSED" });
  });

  it("end the grant at once when the old one is not the last one", async () => {
    const first = await connect();
    const second = await refresh(first.refreshToken);
    await refresh(second.refreshToken);
    await expect(refresh(first.refreshToken)).rejects.toEqual(oauthError("invalid_grant"));
    expect(await delegation.list("ana")).toEqual([]);
  });

  it("survive a lost answer: the retry gets its own pair, and only one line goes on", async () => {
    const first = await connect();
    const [one, two] = await Promise.all([refresh(first.refreshToken), refresh(first.refreshToken)]);
    expect(one.refreshToken).not.toBe(two.refreshToken);
    now += REFRESH_RETRY_MS;
    await expect(refresh(two.refreshToken)).resolves.toBeDefined();
    // A thief and the real client cannot both go on.
    await expect(refresh(one.refreshToken)).rejects.toEqual(oauthError("invalid_grant"));
    expect(await delegation.list("ana")).toEqual([]);
  });

  it("allow only a few retries", async () => {
    const first = await connect();
    for (let i = 0; i < 3; i += 1) await refresh(first.refreshToken);
    await expect(refresh(first.refreshToken)).rejects.toEqual(oauthError("invalid_grant"));
    expect(await delegation.list("ana")).toEqual([]);
  });

  it("can ask for less, never for more, and never for another resource", async () => {
    const first = await connect();
    await expect(refresh(first.refreshToken, { scopes: ["sites:read", "sites:refresh"] })).rejects.toEqual(oauthError("invalid_scope"));
    await expect(refresh(first.refreshToken, { resource: API })).rejects.toEqual(oauthError("invalid_target"));
    const less = await refresh(first.refreshToken, { scopes: ["sites:read"] });
    expect(less.scopes).toEqual(["sites:read"]);
    await expect(delegation.read(bearer(less.accessToken), MCP)).resolves.toMatchObject({
      scopes: ["sites:read"],
      domains: ["shop.example"],
    });
    expect((await refresh(less.refreshToken)).scopes).toEqual(["sites:read", "sites:pause"]);
  });

  it("belong to one client", async () => {
    const { refreshToken } = await connect();
    await expect(refresh(refreshToken, { clientId: "https://evil.example/client.json" })).rejects.toEqual(oauthError("invalid_grant"));
    await expect(refresh(refreshToken)).resolves.toBeDefined();
  });

  it("are not given to a client that does not use them, and its grant ends with the token", async () => {
    const tokens = await connect({ client: { ...CLIENT, refresh: false } });
    expect(tokens.refreshToken).toBeUndefined();
    expect(await delegation.list("ana")).toHaveLength(1);
    now += ACCESS_TOKEN_MS;
    expect(await delegation.list("ana")).toEqual([]);
  });

  it("stop after 90 days, however often they were used", async () => {
    let tokens = await connect();
    now += GRANT_MS - 60_000;
    tokens = await refresh(tokens.refreshToken);
    expect(tokens.expiresIn).toBe(60);
    now += 60_000;
    await expect(refresh(tokens.refreshToken)).rejects.toEqual(oauthError("invalid_grant"));
    await expect(delegation.read(bearer(tokens.accessToken), MCP)).rejects.toEqual(denied);
    expect(await delegation.list("ana")).toEqual([]);
  });
});

describe("registered agents", () => {
  const register = (accountId = "ana") =>
    delegation.registerAgent(human(accountId), { name: "Nightly", scopes: ["sites:read"], domains: "all" });
  const login = (clientId: string, clientSecret: string | undefined, changes: object = {}) =>
    delegation.clientCredentials({ clientId, clientSecret, resource: API, ...changes });

  it("get tokens with their secret, for one resource at a time and without a refresh token", async () => {
    const { clientId, clientSecret, grant } = await register();
    expect(grant).toMatchObject({ client: { id: clientId, name: "Nightly", kind: "agent" }, scopes: ["sites:read"], domains: "all" });
    const tokens = await login(clientId, clientSecret);
    expect(tokens.refreshToken).toBeUndefined();
    await expect(delegation.read(bearer(tokens.accessToken), API)).resolves.toMatchObject({ clientId, grantId: grant.id });
    await expect(delegation.read(bearer(tokens.accessToken), MCP)).rejects.toEqual(denied);
  });

  it("are refused with a wrong secret, a missing resource or more rights", async () => {
    const { clientId, clientSecret } = await register();
    const other = await register("budi");
    await expect(login(clientId, undefined)).rejects.toEqual(oauthError("invalid_client"));
    await expect(login(clientId, other.clientSecret)).rejects.toEqual(oauthError("invalid_client"));
    await expect(login("agent_unknown", clientSecret)).rejects.toEqual(oauthError("invalid_client"));
    await expect(login(clientId, clientSecret, { resource: undefined })).rejects.toEqual(oauthError("invalid_target"));
    await expect(login(clientId, clientSecret, { resource: "https://evil.example" })).rejects.toEqual(oauthError("invalid_target"));
    await expect(login(clientId, clientSecret, { scopes: ["sites:pause"] })).rejects.toEqual(oauthError("invalid_scope"));
  });

  it("get a new secret, which ends the old one and the tokens made with it", async () => {
    const { clientId, clientSecret, grant } = await register();
    const { accessToken } = await login(clientId, clientSecret);
    const next = await delegation.rotateSecret(human(), grant.id);
    await expect(login(clientId, clientSecret)).rejects.toEqual(oauthError("invalid_client"));
    await expect(delegation.read(bearer(accessToken), API)).rejects.toEqual(denied);
    await expect(login(clientId, next)).resolves.toBeDefined();
    await expect(delegation.rotateSecret(human("budi"), grant.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("cannot use the grants of assistants, and assistants cannot use theirs", async () => {
    const { clientId, clientSecret } = await register();
    await expect(login(CLIENT.id, undefined)).rejects.toEqual(oauthError("unauthorized_client"));
    await expect(login(CLIENT.id, clientSecret)).rejects.toEqual(oauthError("invalid_client"));
    await expect(exchange((await approve()).code, { clientId, clientSecret })).rejects.toEqual(oauthError("unauthorized_client"));
    await expect(refresh("x", { clientId, clientSecret })).rejects.toEqual(oauthError("unauthorized_client"));
  });

  it("cannot pile up tokens", async () => {
    const { clientId, clientSecret } = await register();
    for (let i = 0; i < MAX_ACTIVE_TOKENS; i += 1) await login(clientId, clientSecret);
    await expect(login(clientId, clientSecret)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    now += ACCESS_TOKEN_MS;
    await expect(login(clientId, clientSecret)).resolves.toBeDefined();
  });
});

describe("ending access", () => {
  it("works at once, and only for the own account", async () => {
    const { accessToken, refreshToken } = await connect();
    const [grant] = await delegation.list("ana");
    await expect(delegation.revoke(human("budi"), grant?.id ?? "")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(delegation.revoke(human(), "../x")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await delegation.revoke(human(), grant?.id ?? "");
    await expect(delegation.read(bearer(accessToken), MCP)).rejects.toEqual(denied);
    await expect(refresh(refreshToken)).rejects.toEqual(oauthError("invalid_grant"));
    expect((await audit.list("ana"))[0]).toMatchObject({ action: "grant.revoked", actor: { kind: "human" }, target: grant?.id });
  });

  it("ends everything of one account, also approvals that were not used yet", async () => {
    const mine = [await connect(), await connect()];
    const agent = await delegation.registerAgent(human(), { name: "Nightly", scopes: ["sites:read"], domains: "all" });
    const { code } = await approve();
    const { code: other } = await approve({}, human("budi"));
    expect(await delegation.revokeAll("ana")).toBe(4);
    for (const { accessToken } of mine) await expect(delegation.read(bearer(accessToken), MCP)).rejects.toEqual(denied);
    await expect(exchange(code)).rejects.toEqual(oauthError("invalid_grant"));
    await expect(delegation.clientCredentials({ ...agent, resource: API })).rejects.toEqual(oauthError("invalid_client"));
    await expect(exchange(other)).resolves.toBeDefined();
  });

  it("lets a client end a token or its grant, and says nothing about unknown tokens", async () => {
    const first = await connect();
    const end = (token: string, clientId = CLIENT.id) => delegation.revokeToken({ clientId, token });
    await expect(end("unknown")).resolves.toBeUndefined();
    await expect(end(first.accessToken, "https://evil.example/client.json")).rejects.toEqual(oauthError("invalid_grant"));
    await end(first.accessToken);
    await expect(delegation.read(bearer(first.accessToken), MCP)).rejects.toEqual(denied);
    const second = await refresh(first.refreshToken);
    await end(second.refreshToken ?? "");
    await expect(delegation.read(bearer(second.accessToken), MCP)).rejects.toEqual(denied);
    expect(await delegation.list("ana")).toEqual([]);
  });

  it("removes what ran out, and nothing else", async () => {
    await approve();
    await connect();
    now += 60_000;
    expect(await delegation.removeExpired()).toBe(1);
    expect(await delegation.list("ana")).toHaveLength(1);
    now += GRANT_MS;
    expect(await delegation.removeExpired()).toBe(1);
    expect(await store.list("agent_grants")).toEqual([]);
  });

  it("shows the grants of one account, newest first, without anything secret", async () => {
    await connect();
    now += 1_000;
    await delegation.registerAgent(human(), { name: "Nightly", scopes: ["sites:read"], domains: "all" });
    const grants = await delegation.list("ana");
    expect(grants.map(({ client }) => client.name)).toEqual(["Nightly", "Assistant"]);
    expect(Object.keys(grants[1] ?? {}).sort()).toEqual(["client", "createdAt", "domains", "expiresAt", "id", "lastUsedAt", "scopes"]);
    expect(grants[1]?.client).toEqual({ id: CLIENT.id, name: "Assistant", kind: "assistant" });
    expect(Date.parse(grants[1]?.expiresAt ?? "")).toBe(START + GRANT_MS);
    expect(await delegation.list("budi")).toEqual([]);
  });

  it("limits how many grants an account can have", async () => {
    for (let i = 0; i < 50; i += 1) await delegation.registerAgent(human(), { name: `A${i}`, scopes: ["sites:read"], domains: "all" });
    await expect(approve()).rejects.toMatchObject({ code: "RATE_LIMITED" });
  });
});
