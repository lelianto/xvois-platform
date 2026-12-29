import type { FetchLike } from "@xvois/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { ClientDocuments, type ClientDocumentsOptions, matchesRedirect } from "../../src/index.js";

const ID = "https://assistant.example/oauth/client.json";
const DOCUMENT = {
  client_id: ID,
  client_name: "Assistant",
  client_uri: "https://assistant.example",
  redirect_uris: ["https://assistant.example/callback", "http://127.0.0.1:3000/callback"],
  grant_types: ["authorization_code", "refresh_token"],
  token_endpoint_auth_method: "none",
};

let now: number;
let fetched: Array<{ url: string; headers: Record<string, string> }>;

beforeEach(() => {
  now = 0;
  fetched = [];
});

type Answer = { status?: number; headers?: Record<string, string>; body?: unknown };

function setup(answer: Answer | (() => Answer) = {}, options: Partial<ClientDocumentsOptions> = {}) {
  const fetchImpl: FetchLike = async (url, init) => {
    fetched.push({ url, headers: init.headers });
    const { status = 200, headers = {}, body = DOCUMENT } = typeof answer === "function" ? answer() : answer;
    return {
      url,
      status,
      headers: new Headers({ "content-type": "application/json", ...headers }),
      text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
    };
  };
  return new ClientDocuments({
    publicUrl: "https://xvois.com",
    fetchImpl,
    resolver: async (host) => (host === "intranet.example" ? ["10.0.0.7"] : ["93.184.215.14"]),
    now: () => now,
    ...options,
  });
}
const invalid = expect.objectContaining({ name: "OAuthError", code: "invalid_client" });

describe("client documents", () => {
  it("reads who the client says it is and where it may get the answer", async () => {
    expect(await setup().load(ID)).toEqual({
      id: ID,
      name: "Assistant",
      host: "assistant.example",
      uri: "https://assistant.example/",
      redirectUris: DOCUMENT.redirect_uris,
      refresh: true,
    });
    expect(fetched).toEqual([{ url: ID, headers: { accept: "application/json" } }]);
  });

  it.each([
    "",
    "agent_123",
    "http://assistant.example/client.json",
    "https://assistant.example",
    "https://assistant.example/",
    "https://assistant.example/a/../client.json",
    "https://assistant.example/%2e%2e/client.json",
    "https://assistant.example/client.json#x",
    "https://user:secret@assistant.example/client.json",
    "https://ASSISTANT.example/client.json",
    "https://assistant.example:443/client.json",
    "https://assistant.example/client.json ",
    "https://xvois.com/client.json",
    `https://assistant.example/${"x".repeat(600)}`,
    "javascript:alert(1)//x",
  ])("does not fetch the address %j", async (id) => {
    await expect(setup().load(id)).rejects.toEqual(invalid);
    expect(fetched).toEqual([]);
  });

  it.each([
    "https://intranet.example/client.json",
    "https://127.0.0.1/client.json",
    "https://localhost/client.json",
    "https://169.254.169.254/latest/meta-data",
    "https://[::1]/client.json",
    "https://metadata.localhost/client.json",
  ])("never contacts the private address %s, and does not say why", async (id) => {
    const error = await setup()
      .load(id)
      .catch((reason: Error) => reason);
    expect(error).toEqual(invalid);
    expect((error as Error).message).not.toMatch(/block|private|resolve|10\.0/i);
    expect(fetched).toEqual([]);
  });

  it.each<[string, Answer]>([
    ["a redirect", { status: 302, headers: { location: "https://169.254.169.254/" } }],
    ["a missing page", { status: 404 }],
    ["another success status", { status: 203 }],
    ["a web page", { headers: { "content-type": "text/html" } }],
    ["broken JSON", { body: "{" }],
    ["a list", { body: [DOCUMENT] }],
    ["a document that is too large", { body: { ...DOCUMENT, padding: "x".repeat(6_000) } }],
    ["another client_id", { body: { ...DOCUMENT, client_id: `${ID}?x` } }],
    ["no name", { body: { ...DOCUMENT, client_name: undefined } }],
    ["an invisible name", { body: { ...DOCUMENT, client_name: "\u202e\u200b " } }],
    ["no redirect address", { body: { ...DOCUMENT, redirect_uris: [] } }],
    ["a secret", { body: { ...DOCUMENT, client_secret: "x" } }],
    ["a shared-secret method", { body: { ...DOCUMENT, token_endpoint_auth_method: "client_secret_basic" } }],
    ["only a method that XVOIS does not have", { body: { ...DOCUMENT, token_endpoint_auth_methods_supported: ["private_key_jwt"] } }],
    ["no code grant", { body: { ...DOCUMENT, grant_types: ["client_credentials"] } }],
    ["another response type only", { body: { ...DOCUMENT, response_types: ["token"] } }],
  ])("refuses %s, and does not remember the failure", async (_name, answer) => {
    let current: Answer = answer;
    const documents = setup(() => current);
    await expect(documents.load(ID)).rejects.toEqual(invalid);
    expect(fetched).toHaveLength(1);
    current = {};
    await expect(documents.load(ID)).resolves.toBeDefined();
  });

  it("gives up on a server that does not answer", async () => {
    const documents = setup({}, { fetchImpl: () => new Promise(() => undefined), timeoutMs: 20 });
    await expect(documents.load(ID)).rejects.toEqual(invalid);
  });

  it("makes the name safe to show", async () => {
    const name = `Good\u202e\u0000 \n Assistant${"!".repeat(100)}`;
    const client = await setup({ body: { ...DOCUMENT, client_name: name, client_uri: "javascript:alert(1)" } }).load(ID);
    expect(client.name).toBe(`Good Assistant${"!".repeat(46)}`);
    expect(client.uri).toBeUndefined();
  });

  it("accepts a method list that contains none, and gives no refresh token unless the client wants one", async () => {
    const body = { ...DOCUMENT, grant_types: undefined, token_endpoint_auth_methods_supported: ["private_key_jwt", "none"] };
    expect(await setup({ body }).load(ID)).toMatchObject({ refresh: false });
  });

  it.each([
    ["no header", {}, 300],
    ["max-age", { "cache-control": "public, max-age=600" }, 600],
    ["a very long time", { "cache-control": "max-age=99999999" }, 86_400],
  ])("remembers a good document: %s", async (_name, headers: Record<string, string>, seconds) => {
    const documents = setup({ headers });
    await documents.load(ID);
    now += seconds * 1_000 - 1;
    await documents.load(ID);
    expect(fetched).toHaveLength(1);
    now += 1;
    await documents.load(ID);
    expect(fetched).toHaveLength(2);
  });

  it("does not remember a document that asks for it", async () => {
    const documents = setup({ headers: { "cache-control": "no-store" } });
    await documents.load(ID);
    await documents.load(ID);
    expect(fetched).toHaveLength(2);
  });

  it("reads a client on this computer only when that is switched on for tests", async () => {
    const id = "http://127.0.0.1:4100/client.json";
    const body = { ...DOCUMENT, client_id: id };
    await expect(setup({ body }).load(id)).rejects.toEqual(invalid);
    expect(await setup({ body }, { allowLocal: true }).load(id)).toMatchObject({ host: "127.0.0.1:4100" });
    await expect(setup({ body }, { allowLocal: true }).load("http://assistant.example/client.json")).rejects.toEqual(invalid);
  });
});

describe("redirect addresses", () => {
  const web = ["https://assistant.example/callback"];
  const local = ["http://127.0.0.1:3000/callback", "http://localhost/callback", "http://[::1]/callback"];

  it("must be the same text", () => {
    expect(matchesRedirect(web, "https://assistant.example/callback")).toBe(true);
    for (const other of [
      "https://assistant.example/callback/",
      "https://assistant.example/callback?x=1",
      "https://assistant.example/Callback",
      "https://assistant.example:443/callback",
      "https://assistant.example:8443/callback",
      "https://ASSISTANT.example/callback",
      "https://assistant.example.evil.example/callback",
      "https://assistant.example/callback/../evil",
      "http://assistant.example/callback",
      "",
    ]) {
      expect(matchesRedirect(web, other), other).toBe(false);
    }
  });

  it("may use another port on this computer, and nothing else may differ", () => {
    for (const same of [
      "http://127.0.0.1:51234/callback",
      "http://127.0.0.1/callback",
      "http://localhost:1/callback",
      "http://[::1]:9/callback",
    ]) {
      expect(matchesRedirect(local, same), same).toBe(true);
    }
    for (const other of [
      "http://127.0.0.1:51234/other",
      "http://127.0.0.2:3000/callback",
      "https://127.0.0.1:3000/callback",
      "http://127.0.0.1:3000@evil.example/callback",
      "http://127.0.0.1:99999/callback",
      "http://localhost.evil.example/callback",
    ]) {
      expect(matchesRedirect(local, other), other).toBe(false);
    }
  });

  it("are never accepted when they could run code, carry an answer already or are not encrypted", () => {
    for (const bad of [
      "javascript:alert(1)",
      "http://assistant.example/callback",
      "https://assistant.example/callback#part",
      "https://user@assistant.example/callback",
      "https://assistant.example/callback?code=1",
      "https://assistant.example/callback?iss=x",
      "https://assistant.example/a\\b",
      "https://assistant.example/a b",
      "com.assistant.app:/callback",
    ]) {
      expect(matchesRedirect([bad], bad), bad).toBe(false);
    }
  });
});
