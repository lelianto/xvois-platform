import type { GuardedRequestOptions } from "@xvois/shared";
import { expect, it } from "vitest";
import { createKeyCheck, quoteSellers } from "../../lib/server/quote-desk.js";
import type { Seller } from "../../lib/server/sellers.js";
import { createTestKey, keyFile, TEST_KEY_ID } from "../seller-fixture.js";

const { publicKey } = createTestKey();

function setup(answer: (url: string) => { status?: number; body?: unknown; headers?: Record<string, string> }) {
  const state = { now: 0, calls: 0, origin: undefined as string | undefined };
  const fetchImpl = (async (url: string, init: { headers: Record<string, string> }) => {
    state.calls += 1;
    state.origin = init.headers.origin;
    const { status = 200, body = keyFile(publicKey), headers = { "access-control-allow-origin": "*" } } = answer(url);
    return { url, status, headers: new Headers(headers), text: async () => JSON.stringify(body) };
  }) as GuardedRequestOptions["fetchImpl"];
  const check = createKeyCheck({
    request: { fetchImpl, resolver: async () => ["93.184.216.34"] },
    now: () => state.now,
    publicUrl: "https://xvois.com/",
  });
  return { state, ask: () => check("acmemail.example", TEST_KEY_ID) };
}

it("sees a key file the way a browser does", async () => {
  expect(await setup(() => ({})).ask()).toBe(true);
  expect(await setup(() => ({ headers: {} })).ask()).toBe(false);
  expect(await setup(() => ({ status: 404 })).ask()).toBe(false);
  expect(await setup(() => ({ status: 301 })).ask()).toBe(false);
  expect(await setup(() => ({ body: keyFile(publicKey, { kid: "other" }) })).ask()).toBe(false);
});

it("uses an active legacy key from the seller only when its JWKS returns 404", async () => {
  const legacy = {
    domain: "acmemail.example",
    keys: [{ keyId: TEST_KEY_ID, publicKey, alg: "ed25519", status: "active", use: ["quote"] }],
  };
  const missing = setup((url) => (url.endsWith("/jwks.json") ? { status: 404 } : { body: legacy }));
  expect(await missing.ask()).toBe(true);
  expect(missing.state.calls).toBe(2);
  const withdrawn = setup((url) => ({ body: url.endsWith("/jwks.json") ? { keys: [] } : legacy }));
  expect(await withdrawn.ask()).toBe(false);
  expect(withdrawn.state.calls).toBe(1);
});

it("asks as a page of this site, and accepts only an answer that this site may read", async () => {
  const only = (reader: string) => setup(() => ({ headers: { "access-control-allow-origin": reader } }));
  const named = only("https://xvois.com");
  expect(await named.ask()).toBe(true);
  expect(named.state.origin).toBe("https://xvois.com");
  expect(await only("https://other.example").ask()).toBe(false);
});

it("does not warn when it cannot tell", async () => {
  expect(await setup(() => ({ status: 503 })).ask()).toBeUndefined();
  const down = setup(() => {
    throw new Error("down");
  });
  expect(await down.ask()).toBeUndefined();
});

it("asks a seller at most once a minute", async () => {
  const { state, ask } = setup(() => ({}));
  await Promise.all([ask(), ask()]);
  expect(state.calls).toBe(1);
  state.now = 60_000;
  await ask();
  expect(state.calls).toBe(2);
});

it("offers only sellers with an approved price", async () => {
  const seller = (domain: string, priceType: string) =>
    ({ domain, name: domain, approved: () => ({ offers: [{ price: { priceType } }], pages: [] }) }) as unknown as Seller;
  const live = async () => [seller("a.example", "fixed"), seller("b.example", "quote_only")];
  expect(await quoteSellers({ live, find: async () => undefined })).toEqual([{ domain: "a.example", name: "a.example" }]);
});
