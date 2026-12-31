import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore } from "@xvois/store";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createSellerAgents } from "../../lib/server/agents.js";
import { createCommerce } from "../../lib/server/commerce.js";
import { createBuyerCheckouts } from "../../lib/server/buyer-checkout.js";
import { createCommerceHttp, type CommerceHttp, type CommerceHttpOptions } from "../../lib/server/http.js";
import { createSellerDirectory } from "../../lib/server/sellers.js";
import { createTestKey, TEST_KEY_ID, writeSellerFixture } from "../seller-fixture.js";

const NOW = Date.parse("2026-12-23T08:00:00.000Z");
let now = NOW;
let dir: string;
let http: CommerceHttp;
let logged: unknown[];

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "xvois-seller-"));
  await writeSellerFixture(dir, NOW);
});
afterAll(() => rm(dir, { recursive: true, force: true }));
beforeEach(() => {
  now = NOW;
  logged = [];
  http = setup(createTestKey().privateKey);
});

function setup(
  signingKey?: string,
  readKey?: () => Promise<string | false | undefined>,
  buyer?: Pick<CommerceHttpOptions, "buyerCheckout" | "buyerCheckoutClients">,
): CommerceHttp {
  const siteUrl = "https://xvois.com";
  const sellers = createSellerDirectory({
    fixed: [{ domain: "acmemail.example", dir }],
    keyFor: () => (signingKey ? { privateKey: signingKey, keyId: TEST_KEY_ID } : undefined),
    now: () => now,
  });
  const commerce = createCommerce({ sellers, now: () => now });
  return createCommerceHttp({
    commerce,
    agents: createSellerAgents({ sellers, commerce, siteUrl }),
    siteUrl,
    ...(readKey ? { readKey } : {}),
    now: () => now,
    onError: (error) => logged.push(error),
    ...buyer,
  });
}

const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`https://xvois.com${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const START = { seller: "acmemail.example", offerId: "offer_start" };

it("returns the same A2A human approval link only to a registered Buyer Agent with a valid quote", async () => {
  now = Date.now();
  const key = createTestKey();
  const token = "fixture-agent-token-used-only-for-this-test";
  const buyerCheckout = createBuyerCheckouts(new MemoryStore());
  const api = setup(key.privateKey, async () => key.publicKey, {
    buyerCheckout,
    buyerCheckoutClients: JSON.stringify({
      "buyer-agent": { tokenHash: createHash("sha256").update(token).digest("hex"), sellers: [START.seller] },
    }),
  });
  vi.stubEnv(
    "XVOIS_UCP_PARTNERS",
    JSON.stringify({
      [START.seller]: { endpoint: `https://${START.seller}/ucp`, key: token, offer: START.offerId },
    }),
  );
  try {
    const { quote } = await (await api.quote(post("/api/quotes", START))).json();
    const ask = (authorization?: string) =>
      api.a2a(
        post(
          "/a2a",
          {
            jsonrpc: "2.0",
            id: "rpc",
            method: "SendMessage",
            params: {
              message: {
                messageId: "approval-request",
                role: "ROLE_USER",
                parts: [{ data: { action: "prepare_checkout", seller: START.seller, quote } }],
              },
            },
          },
          { "A2A-Version": "1.0", ...(authorization && { authorization }) },
        ),
      );
    expect((await ask()).status).toBe(401);
    const response = await ask(`Bearer ${token}`);
    expect(response.status).toBe(200);
    const first = await response.json();
    const data = first.result.message.parts.find((part: { data?: unknown }) => part.data).data;
    const url = new URL(data.approvalUrl);
    expect(url.pathname).toBe("/checkout/approve");
    const repeat = await (await ask(`Bearer ${token}`)).json();
    expect(repeat.result.message.parts).toEqual(first.result.message.parts);
    expect(await buyerCheckout.read(url.searchParams.get("id") ?? "")).toMatchObject({ buyerAgent: "buyer-agent", seller: START.seller });
  } finally {
    vi.unstubAllEnvs();
  }
});

describe("POST /api/quotes", () => {
  it("answers any site with a signed quote that is not stored by caches", async () => {
    const response = await http.quote(post("/api/quotes", START));
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      quote: { offer: { id: "offer_start" }, signature: { alg: "ed25519", keyId: TEST_KEY_ID } },
    });
  });

  it("explains requests it cannot use", async () => {
    const answer = async (body: unknown, headers?: Record<string, string>) => {
      const response = await http.quote(post("/api/quotes", body, headers));
      return [response.status, ((await response.json()) as { error: { code: string } }).error.code];
    };
    expect(await answer("{")).toEqual([400, "VALIDATION_FAILED"]);
    expect(await answer({ ...START, extra: 1 })).toEqual([400, "VALIDATION_FAILED"]);
    expect(await answer({ ...START, offerId: "missing" })).toEqual([404, "NOT_FOUND"]);
    expect(await answer({ ...START, offerId: "offer_contact_us_for_custom_pricing" })).toEqual([422, "QUOTE_OFFER_NOT_QUOTABLE"]);
    expect(await answer(START, { "content-type": "text/plain" })).toEqual([415, "VALIDATION_FAILED"]);
    expect(await answer({ ...START, request: { text: "x".repeat(40_000) } })).toEqual([413, "VALIDATION_FAILED"]);
    expect(logged).toEqual([]);
  });

  it("hides a server problem from the caller and reports it to the log", async () => {
    const response = await setup(undefined).quote(post("/api/quotes", START));
    expect(response.status).toBe(500);
    expect(await response.text()).not.toMatch(/key|XVOIS_/i);
    expect(logged).toHaveLength(1);
  });

  it("slows down one client without blocking the others", async () => {
    // Cloud Run adds the real address last. What a client writes before it does not count.
    const from = (address: string, fake = "1.1.1.1") =>
      http.quote(post("/api/quotes", START, { "x-forwarded-for": `${fake}, ${address}` })).then((response) => response.status);
    for (let index = 0; index < 30; index += 1) expect(await from("9.9.9.9", `10.0.0.${index}`)).toBe(200);
    const refused = await http.quote(post("/api/quotes", START, { "x-forwarded-for": "9.9.9.9" }));
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await from("8.8.8.8")).toBe(200);
    now += 60_000;
    expect(await from("9.9.9.9")).toBe(200);
  });
});

describe("GET /api/quotes/key", () => {
  const ask = async (published: string | false | undefined, seller = "acmemail.example") => {
    const response = await setup(createTestKey().privateKey, async () => published).quoteKey(
      new Request(`https://xvois.com/api/quotes/key?seller=${seller}`),
    );
    return [response.status, await response.json()];
  };

  it("gives the key that the seller has on its own website, and never the one that XVOIS holds", async () => {
    expect(await ask("from-the-seller")).toEqual([200, { keyId: TEST_KEY_ID, from: "seller", publicKey: "from-the-seller" }]);
    expect(await ask(false)).toEqual([200, { keyId: TEST_KEY_ID, from: "seller", missing: true }]);
    expect(await ask(undefined)).toEqual([200, { keyId: TEST_KEY_ID, from: "seller", missing: false }]);
  });

  it("reads no website that has no live agent", async () => {
    expect((await ask("key", "other.example"))[0]).toBe(404);
  });
});

describe("POST /a2a", () => {
  const call = async (data: Record<string, unknown>) => {
    const message = { messageId: "m1", role: "ROLE_USER", parts: [{ data }] };
    const body = { jsonrpc: "2.0", id: "1", method: "SendMessage", params: { message } };
    const response = await http.a2a(post("/a2a", body, { "a2a-version": "1.0" }));
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };

  it("lists offers and signs quotes for other agents", async () => {
    expect(JSON.stringify((await call({ action: "list_offers", seller: "acmemail.example" })).body)).toContain("offer_start");
    const answer = await call({ action: "request_quote", ...START });
    expect(answer.status).toBe(200);
    expect(JSON.stringify(answer.body)).toContain('"alg":"ed25519"');
  });

  it("takes no orders", async () => {
    expect(JSON.stringify((await call({ action: "place_order", quote: {} })).body)).toContain("ORDERS_DISABLED");
  });

  it("publishes a card with only the skills that work", async () => {
    const card = (await http.agentCard().json()) as { supportedInterfaces: unknown[]; skills: Array<{ id: string }> };
    expect(card.supportedInterfaces).toEqual([{ url: "https://xvois.com/a2a", protocolBinding: "JSONRPC", protocolVersion: "1.0" }]);
    expect(card.skills.map((skill) => skill.id)).toEqual(["list_offers", "request_quote"]);
  });
});
