import type { XvoisError } from "@xvois/shared";
import { MemoryStore } from "@xvois/store";
import { generateKeyPair, SignJWT, UnsecuredJWT } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createFlows, createGoogleFromEnv, type GoogleSignIn } from "../src/index.js";
import { type FakeGoogle, startFakeGoogle } from "./fake-google.js";

const clientId = "xvois-client";
const clientSecret = "xvois-client-secret";
const publicUrl = "http://localhost:3000";
let fake: FakeGoogle;
let google: GoogleSignIn;
let store: MemoryStore;
const clock = { ahead: 0 };

beforeAll(async () => {
  fake = await startFakeGoogle({ clientId, clientSecret });
});
afterAll(() => fake.close());
beforeEach(() => {
  clock.ahead = 0;
  fake.person = { sub: "google-ana", email: "Ana@gmail.com", email_verified: true, name: "Ana" };
  fake.cancel = false;
  fake.claims = (claims) => claims;
  fake.token = (token) => token;
  fake.lastExchange = undefined;
  store = new MemoryStore();
  const now = () => Date.now() + clock.ahead;
  google = createGoogleFromEnv(env(), publicUrl, { flows: createFlows({ store, now }), now })!;
});
const env = (more: Record<string, string> = {}) => ({
  XVOIS_GOOGLE_CLIENT_ID: clientId,
  XVOIS_GOOGLE_CLIENT_SECRET: clientSecret,
  XVOIS_GOOGLE_ISSUER: fake.issuer,
  ...more,
});

/** What the browser does: it follows the redirect to Google and comes back with the answer. */
async function visit(url: string): Promise<URLSearchParams> {
  const response = await fetch(url, { redirect: "manual" });
  const back = new URL(response.headers.get("location") ?? "");
  expect(`${back.origin}${back.pathname}`).toBe(`${publicUrl}/api/auth/google/callback`);
  return back.searchParams;
}
async function signIn(next?: string) {
  const { url, token } = await google.start(next);
  return google.finish({ params: await visit(url), token });
}
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => "OK",
    (error: XvoisError) => error.details.problem,
  );

describe("Google sign-in", () => {
  it("returns the checked person and the page to go back to", async () => {
    expect(await signIn("/sites")).toEqual({
      profile: { subject: "google-ana", email: "ana@gmail.com", authoritative: true, name: "Ana" },
      emailVerified: true,
      next: "/sites",
    });
    expect(fake.lastExchange?.code_verifier).toMatch(/^[\w-]{43}$/);
    expect(await store.list("signin_flows")).toEqual([]);
  });

  it("asks only for the name and the address, and shows Google neither the verifier nor the cookie", async () => {
    const { url, token } = await google.start();
    const asked = new URL(url).searchParams;
    expect(asked.get("scope")).toBe("openid email profile");
    expect(asked.get("code_challenge_method")).toBe("S256");
    expect(url).not.toContain(token);
    expect(url).not.toContain(clientSecret);
  });

  it.each([
    ["a Gmail address", { email: "ana@gmail.com" }, true],
    ["a Workspace address", { email: "ana@shop.example", hd: "shop.example" }, true],
    ["another address, although Google saw it verified", { email: "ana@shop.example" }, false],
    ["a Gmail address that is not verified", { email: "ana@gmail.com", email_verified: false }, false],
    ["a Workspace address that is not verified", { email: "ana@shop.example", hd: "shop.example", email_verified: false }, false],
    ["a host that only looks like Gmail", { email: "ana@gmail.com.evil.example" }, false],
  ])("knows whether Google is the authority for %s", async (_name, person, authoritative) => {
    fake.person = { ...fake.person, ...person };
    expect((await signIn()).profile.authoritative).toBe(authoritative);
  });

  it("refuses a state that was stolen and is used in another browser", async () => {
    const victim = await google.start();
    const attacker = await google.start();
    const params = await visit(victim.url);
    expect(await failure(google.finish({ params, token: attacker.token }))).toBe("GOOGLE_FAILED");
    expect(await failure(google.finish({ params, token: undefined }))).toBe("GOOGLE_FAILED");
    expect(fake.lastExchange).toBeUndefined();
    expect(await failure(google.finish({ params, token: victim.token }))).toBe("OK");
  });

  it("refuses an answer for the browser of someone else, so nobody is signed in to the account of an attacker", async () => {
    const attacker = await google.start();
    const victim = await google.start();
    const params = await visit(attacker.url);
    expect(await failure(google.finish({ params, token: victim.token }))).toBe("GOOGLE_FAILED");
  });

  it("uses an answer once, and only for 10 minutes", async () => {
    const first = await google.start();
    const params = await visit(first.url);
    expect(await failure(google.finish({ params, token: first.token }))).toBe("OK");
    expect(await failure(google.finish({ params, token: first.token }))).toBe("GOOGLE_FAILED");
    const late = await google.start();
    const lateParams = await visit(late.url);
    clock.ahead = 10 * 60_000;
    expect(await failure(google.finish({ params: lateParams, token: late.token }))).toBe("GOOGLE_FAILED");
  });

  it("refuses a token that was made for another sign-in", async () => {
    fake.claims = (claims) => ({ ...claims, nonce: "from-another-sign-in" });
    expect(await failure(signIn())).toBe("GOOGLE_FAILED");
    fake.claims = ({ nonce: _nonce, ...claims }) => claims;
    expect(await failure(signIn())).toBe("GOOGLE_FAILED");
  });

  it.each([
    ["another app", { aud: "other-client" }],
    ["several apps", { aud: [clientId, "other-client"], azp: "other-client" }],
    ["this app, but given to another one", { azp: "other-client" }],
    ["another issuer", { iss: "https://accounts.google.com.evil.example" }],
    ["an earlier time", { iat: 1_700_000_000, exp: 1_700_003_600 }],
    ["nobody", { sub: undefined }],
    ["no address", { email: undefined }],
  ])("refuses a token for %s", async (_name, change) => {
    fake.claims = (claims) => ({ ...claims, ...change });
    expect(await failure(signIn())).toBe("GOOGLE_FAILED");
  });

  it("refuses a token that Google did not sign", async () => {
    const other = await generateKeyPair("RS256");
    const claims = () => ({ iss: fake.issuer, aud: clientId, sub: "google-ana", email: "ana@gmail.com", email_verified: true });
    fake.token = () =>
      new SignJWT(claims()).setProtectedHeader({ alg: "RS256", kid: "k1" }).setExpirationTime("1h").setIssuedAt().sign(other.privateKey);
    expect(await failure(signIn())).toBe("GOOGLE_FAILED");
    fake.token = () => new UnsecuredJWT(claims()).setExpirationTime("1h").setIssuedAt().encode();
    expect(await failure(signIn())).toBe("GOOGLE_FAILED");
    // Only the algorithm of Google counts, whatever the token itself says.
    fake.token = () =>
      new SignJWT(claims()).setProtectedHeader({ alg: "HS256", kid: "k1" }).setExpirationTime("1h").setIssuedAt().sign(Buffer.alloc(64, 1));
    expect(await failure(signIn())).toBe("GOOGLE_FAILED");
  });

  it("keeps a refusal by the person apart from a problem, and remembers the page", async () => {
    fake.cancel = true;
    const error = (await signIn("/sites").catch((caught: unknown) => caught)) as XvoisError;
    expect(error.details).toMatchObject({ problem: "GOOGLE_CANCELLED", next: "/sites" });
  });

  it("drops a page of another site", async () => {
    expect((await signIn("https://evil.example/")).next).toBeUndefined();
    expect((await signIn("//evil.example")).next).toBeUndefined();
  });

  it("puts no token, code or address in its errors", async () => {
    fake.claims = (claims) => ({ ...claims, aud: "other-client" });
    const error = (await signIn().catch((caught: unknown) => caught)) as XvoisError;
    expect(error.message).toContain("ERR_JWT_CLAIM_VALIDATION_FAILED");
    const shown = JSON.stringify([error.message, error.details, String(error.cause ?? "")]);
    for (const secret of ["ana@gmail.com", "google-ana", fake.lastExchange?.code ?? "-", clientSecret]) expect(shown).not.toContain(secret);
  });
});

describe("Google out of reach", () => {
  it("fails with a problem that a page can show, and works again later", async () => {
    const gone = await startFakeGoogle({ clientId, clientSecret });
    const port = Number(new URL(gone.issuer).port);
    await gone.close();
    const flows = createFlows({ store });
    const client = createGoogleFromEnv(env({ XVOIS_GOOGLE_ISSUER: gone.issuer }), publicUrl, { flows })!;
    expect(await failure(client.start())).toBe("GOOGLE_FAILED");
    const back = await startFakeGoogle({ clientId, clientSecret, port });
    expect(await failure(client.start())).toBe("OK");
    await back.close();
  });
});

describe("createGoogleFromEnv", () => {
  const flows = createFlows({ store: new MemoryStore() });
  const open = (values: Record<string, string>, url = publicUrl) => createGoogleFromEnv(values, url, { flows });

  it("is off until both values are set", () => {
    expect(open({})).toBeUndefined();
    expect(open({ XVOIS_GOOGLE_CLIENT_ID: "a" })).toBeUndefined();
    expect(open({ XVOIS_GOOGLE_CLIENT_SECRET: "b" })).toBeUndefined();
    expect(open({ XVOIS_GOOGLE_CLIENT_ID: "a", XVOIS_GOOGLE_CLIENT_SECRET: "b" }, "https://xvois.com")).toBeDefined();
  });

  it("refuses any other issuer on a real server, also when Google is off", () => {
    expect(() => open(env(), "https://xvois.com")).toThrow(/XVOIS_GOOGLE_ISSUER/);
    expect(() => open(env({ K_SERVICE: "web" }))).toThrow(/XVOIS_GOOGLE_ISSUER/);
    expect(() => open({ XVOIS_GOOGLE_ISSUER: "https://evil.example" }, "https://xvois.com")).toThrow(/XVOIS_GOOGLE_ISSUER/);
    expect(open(env({ XVOIS_GOOGLE_ISSUER: "https://accounts.google.com" }), "https://xvois.com")).toBeDefined();
  });
});
