import { readFile } from "node:fs/promises";
import type { Offer } from "@xvois/compiler";
import { createEd25519QuoteSigner, issueQuote, type Quote } from "@xvois/trust";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { POST } from "@/app/api/vois/ucp/route";
import { UCP_VERSION } from "@/lib/ucp-checkout";
import { createTestKey, SELLER, TEST_KEY_ID } from "../seller-fixture";

const { keyRequest, merchant, platformIfReady, complete } = vi.hoisted(() => ({
  keyRequest: vi.fn(),
  merchant: vi.fn(),
  platformIfReady: vi.fn(),
  complete: vi.fn(),
}));
vi.mock("@/lib/server/http", () => ({ getCommerceHttp: () => ({ quoteKey: keyRequest }) }));
vi.mock("@/lib/server/platform", () => ({ platformIfReady }));
vi.mock("@/lib/server/checkout-attribution", () => ({ createCheckoutAttribution: () => ({ complete }) }));
vi.mock("@/lib/server/ucp-checkout", async (original) => ({
  ...(await original<typeof import("@/lib/server/ucp-checkout")>()),
  sellerCheckoutRequest: merchant,
}));

const keys = createTestKey();
const requestId = "29f807ef-29cb-4bd5-9d75-a46be40efd61";
let quote: Quote;
beforeAll(async () => {
  const offers = JSON.parse(await readFile("fixtures/sellers/acmemail.example/offers.json", "utf8")) as Offer[];
  const start = { ...offers.find((offer) => offer.id === "offer_start")!, validUntil: new Date(Date.now() + 86_400_000).toISOString() };
  quote = await issueQuote(
    { offer: start, request: {}, siteUrl: `https://${SELLER}/`, now: new Date().toISOString() },
    createEd25519QuoteSigner(keys.privateKey, TEST_KEY_ID),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

function setup(config: { item?: string; sandbox?: boolean } = {}) {
  vi.stubEnv(
    "XVOIS_UCP_PARTNERS",
    JSON.stringify({
      [SELLER]: {
        endpoint: `https://${SELLER}/api/ucp`,
        key: "x".repeat(32),
        offer: "offer_start",
        item: "credit-top-up:{amountIdr}",
        ...config,
      },
    }),
  );
  keyRequest.mockImplementation(() => Response.json({ keyId: TEST_KEY_ID, publicKey: keys.publicKey }));
  return (data: object) =>
    POST(
      new Request("https://xvois.com/api/vois/ucp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ seller: SELLER, requestId, ...data }),
      }),
    );
}

const ucp = { version: UCP_VERSION };
const id = "checkout-from-seller";
const href = `https://${SELLER}/checkout/${id}`;
const reply = (data: object) => ({ status: 200, text: () => JSON.stringify(data) });

it("binds a verified quote to the merchant request and confirms only the matching seller order", async () => {
  const send = setup();
  const amount = quote.totals.total.amount;
  const snapshot = { ucp, id, currency: "IDR", totals: [{ type: "total", amount: amount * 100 }] };
  merchant.mockResolvedValueOnce(reply({ ...snapshot, status: "requires_escalation", continue_url: href }));
  const created = await send({ action: "create", quote });
  expect(created.status).toBe(200);
  const { statusToken, ...review } = await created.json();
  expect(review).toEqual({ id, currency: "IDR", amount, status: "review", href });
  expect(statusToken).toMatch(/^[\w-]{43}$/);
  expect(merchant).toHaveBeenCalledWith(
    expect.objectContaining({
      quoteId: quote.quoteId,
      idempotencyKey: requestId,
      body: { line_items: [{ item: { id: `credit-top-up:${amount}` }, quantity: 1 }] },
    }),
  );
  merchant.mockResolvedValueOnce(reply({ ...snapshot, status: "completed", order: { id: "topup-order" } }));
  const status = await send({ action: "status", id, currency: "IDR", amount, statusToken });
  expect(await status.json()).toEqual({ id, currency: "IDR", amount, status: "confirmed", order: "topup-order", statusToken });
});

it("does not query merchant status for a caller who changes the checkout ID or amount", async () => {
  const send = setup();
  const amount = quote.totals.total.amount;
  merchant.mockResolvedValueOnce(
    reply({
      ucp,
      id,
      currency: "IDR",
      status: "requires_escalation",
      continue_url: href,
      totals: [{ type: "total", amount: amount * 100 }],
    }),
  );
  const { statusToken } = await (await send({ action: "create", quote })).json();
  merchant.mockClear();
  expect((await send({ action: "status", id: "another-checkout", currency: "IDR", amount, statusToken })).status).toBe(403);
  expect((await send({ action: "status", id, currency: "IDR", amount: amount + 1, statusToken })).status).toBe(403);
  expect(merchant).not.toHaveBeenCalled();
});

it("returns the verified merchant order when recording attribution temporarily fails", async () => {
  const send = setup();
  const amount = quote.totals.total.amount;
  const snapshot = { ucp, id, currency: "IDR", totals: [{ type: "total", amount: amount * 100 }] };
  merchant.mockResolvedValueOnce(reply({ ...snapshot, status: "requires_escalation", continue_url: href }));
  const { statusToken } = await (await send({ action: "create", quote })).json();

  platformIfReady.mockReturnValue({ store: {} });
  complete.mockRejectedValueOnce(new Error("Store temporarily unavailable"));
  merchant.mockResolvedValueOnce(reply({ ...snapshot, status: "completed", order: { id: "topup-order" } }));

  const response = await send({ action: "status", id, currency: "IDR", amount, statusToken });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ id, status: "confirmed", order: "topup-order" });
});

it("requires explicit sandbox opt-in and supports a currency-neutral minor-unit item", async () => {
  vi.stubEnv("XVOIS_UCP_ALLOW_SANDBOX", "false");
  const send = setup({ sandbox: true, item: "top-up:{amountMinor}" });
  expect((await send({ action: "create", quote })).status).toBe(404);
  expect(merchant).not.toHaveBeenCalled();
  vi.stubEnv("XVOIS_UCP_ALLOW_SANDBOX", "true");
  const amount = quote.totals.total.amount * 100;
  merchant.mockResolvedValueOnce(
    reply({
      ucp,
      id,
      currency: "IDR",
      status: "requires_escalation",
      continue_url: href,
      totals: [{ type: "total", amount }],
    }),
  );
  expect((await send({ action: "create", quote })).status).toBe(200);
  expect(merchant).toHaveBeenCalledWith(
    expect.objectContaining({
      body: { line_items: [{ item: { id: `top-up:${amount}` }, quantity: 1 }] },
    }),
  );
});

it("does not call the merchant for a changed signed quote or hand off on a changed seller total", async () => {
  const send = setup();
  const changed = structuredClone(quote);
  changed.totals.total.amount++;
  expect((await send({ action: "create", quote: changed })).status).toBe(409);
  expect(merchant).not.toHaveBeenCalled();
  merchant.mockResolvedValueOnce(
    reply({
      ucp,
      id,
      currency: "IDR",
      status: "requires_escalation",
      continue_url: href,
      totals: [{ type: "total", amount: changed.totals.total.amount * 100 }],
    }),
  );
  expect((await send({ action: "create", quote })).status).toBe(409);
});
