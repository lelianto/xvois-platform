import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore, type Store } from "@xvois/store";
import { createCompactSigner, hashQuote, verifyCompact, verifyQuote, type Quote } from "@xvois/trust";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCommerce, type Commerce } from "../../lib/server/commerce.js";
import { createSellerDirectory } from "../../lib/server/sellers.js";
import { createTestKey, TEST_KEY_ID, writeSellerFixture } from "../seller-fixture.js";

const NOW = Date.parse("2026-12-23T08:00:00.000Z");
const key = createTestKey();
let dir: string;
let commerce: Commerce;
const make = (change: { bundleDir?: string; signingKey?: string; now?: () => number; quoteStore?: Store } = {}) => {
  const { bundleDir, signingKey: privateKey, now } = { bundleDir: dir, signingKey: key.privateKey, now: () => NOW, ...change };
  const sellers = createSellerDirectory({
    fixed: [{ domain: "acmemail.example", dir: bundleDir }],
    keyFor: () => (privateKey ? { privateKey, keyId: TEST_KEY_ID } : undefined),
    now,
  });
  return createCommerce({ sellers, now, quoteStore: change.quoteStore });
};
const rejection = (work: Promise<unknown>) =>
  work.then(
    () => "accepted",
    (error: { code?: string }) => error.code,
  );

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "xvois-seller-"));
  await writeSellerFixture(dir, NOW);
  commerce = make();
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe("offers", () => {
  it("lists the current offers of the one connected seller", async () => {
    const offers = await commerce.listOffers({});
    expect(offers.map((offer) => offer.id)).toContain("offer_start");
    expect(await commerce.listOffers({ seller: "AcmeMail.example" })).toHaveLength(offers.length);
  });

  it("leaves out offers past their date and knows no other seller", async () => {
    expect(await make({ now: () => NOW + 31 * 86_400_000 }).listOffers({})).toEqual([]);
    expect(await rejection(commerce.listOffers({ seller: "example.com" }))).toBe("NOT_FOUND");
  });
});

describe("signed quotes", () => {
  it("signs an approved checkout for a firm single-item quote and rejects a changed destination", async () => {
    const firmDir = join(dir, "firm");
    await writeSellerFixture(firmDir, NOW, (offer) => ({
      ...offer,
      price: { ...offer.price, tax: { treatment: "included" }, fees: [] },
    }));
    const sellers = createSellerDirectory({
      fixed: [{ domain: "acmemail.example", dir: firmDir }],
      keyFor: () => ({ privateKey: key.privateKey, keyId: TEST_KEY_ID }),
      now: () => NOW,
    });
    const seller = (await sellers.find("acmemail.example"))!;
    const approved = seller.approved();
    const checkoutUrl = "https://pay.example/checkout/start";
    seller.approved = () => ({ ...approved, buyLinks: { offers: { offer_start: checkoutUrl } } });
    const service = createCommerce({ sellers: { ...sellers, find: async () => seller }, now: () => NOW });
    const request = { seller: seller.domain, offerId: "offer_start" };
    const quote = await service.requestQuote(request);
    expect(quote).toMatchObject({ priceBasis: "firm", checkoutUrl });
    const verify = (value: unknown) => verifyQuote(value, { publicKey: key.publicKey, now: new Date(NOW) }).valid;
    expect(verify(quote)).toBe(true);
    expect(verify({ ...quote, checkoutUrl: "https://other.example/checkout" })).toBe(false);
    expect(verify({ ...quote, checkoutUrl: undefined })).toBe(false);
    expect(await service.requestQuote({ ...request, request: { quantity: 2 } })).not.toHaveProperty("checkoutUrl");
    const buyer = createCompactSigner(createTestKey().privateKey);
    const acceptance = buyer.signSync({
      typ: "xvois-quote-acceptance",
      quoteHash: hashQuote(quote),
      buyerKey: buyer.publicKey,
      spendingLimit: null,
    });
    expect(await rejection(service.agree({ quote, acceptance, buyerKey: buyer.publicKey }))).toBe("accepted");
    seller.approved = () => ({ ...approved, buyLinks: { general: checkoutUrl, offers: {} } });
    expect(await rejection(service.agree({ quote, acceptance, buyerKey: buyer.publicKey }))).toBe("OFFER_INVALID");
    expect(await service.requestQuote(request)).not.toHaveProperty("checkoutUrl");
    seller.approved = () => ({ ...approved, buyLinks: { offers: { offer_start: "https://wa.me/12025550123" } } });
    expect(await service.requestQuote(request)).not.toHaveProperty("checkoutUrl");
  });

  it("shares the seller's quote budget across replicas and resets at the next minute", async () => {
    const quoteStore = new MemoryStore();
    let at = NOW;
    const replicas = [make({ quoteStore, now: () => at }), make({ quoteStore, now: () => at })];
    const input = { seller: "acmemail.example", offerId: "offer_start" };
    const results = await Promise.all(Array.from({ length: 61 }, (_, index) => rejection(replicas[index % 2]!.requestQuote(input))));
    expect(results.filter((result) => result === "accepted")).toHaveLength(60);
    expect(results.filter((result) => result === "RATE_LIMITED")).toHaveLength(1);
    at += 60_000;
    expect(await rejection(replicas[0]!.requestQuote(input))).toBe("accepted");
  });

  it("signs the published price with the seller key and says why it is not final", async () => {
    const quote = await commerce.requestQuote({ seller: "acmemail.example", offerId: "offer_start" });
    const check = verifyQuote(quote, { now: new Date(NOW), publicKey: key.publicKey, expected: { domain: "acmemail.example" } });
    expect(check.reasons).toEqual([]);
    expect(quote.totals.total).toEqual({ amount: 99_000, currency: "IDR" });
    expect(quote.merchant).toMatchObject({ domain: "acmemail.example", verified: true });
    expect(quote.priceBasis).toBe("indicative");
    expect(quote.basisReasons.join(" ")).toContain("Tax");
  });

  it("refuses unknown offers, unpriced offers, expired offers and other sellers", async () => {
    const ask = (offerId: string, seller = "acmemail.example", from = commerce) => rejection(from.requestQuote({ seller, offerId }));
    expect(await ask("missing")).toBe("NOT_FOUND");
    expect(await ask("offer_contact_us_for_custom_pricing")).toBe("QUOTE_OFFER_NOT_QUOTABLE");
    expect(await ask("offer_start", "acmemail.example", make({ now: () => NOW + 31 * 86_400_000 }))).toBe("OFFER_STALE");
    expect(await ask("offer_start", "evil.example")).toBe("NOT_FOUND");
  });

  it("reports missing seller data as a server problem, not as a bad request", async () => {
    expect(
      await rejection(make({ bundleDir: join(dir, "missing") }).requestQuote({ seller: "acmemail.example", offerId: "offer_start" })),
    ).toBe("CONFIG_ERROR");
  });

  it("never falls back to another key when none is set", async () => {
    expect(await rejection(make({ signingKey: undefined }).requestQuote({ seller: "acmemail.example", offerId: "offer_start" }))).toBe(
      "CONFIG_ERROR",
    );
  });
});

describe("agreements", () => {
  const buyer = createCompactSigner(createTestKey().privateKey);
  const accept = (quote: Quote, change: Record<string, unknown> = {}, signer = buyer) =>
    signer.signSync({
      typ: "xvois-quote-acceptance",
      quoteHash: hashQuote(quote),
      buyerKey: buyer.publicKey,
      spendingLimit: null,
      ...change,
    });
  let quote: Quote;
  beforeAll(async () => {
    quote = await commerce.requestQuote({ seller: "acmemail.example", offerId: "offer_start" });
  });
  const agree = (acceptance: string, from = commerce, value: unknown = quote) =>
    from.agree({ quote: value, buyerKey: buyer.publicKey, acceptance });

  it("answers the buyer's signature with a receipt from the seller key", async () => {
    const { receipt } = await agree(accept(quote));
    const check = verifyCompact(receipt, key.publicKey);
    expect(check).toMatchObject({
      valid: true,
      payload: {
        typ: "xvois-quote-receipt",
        keyId: TEST_KEY_ID,
        seller: "acmemail.example",
        quoteId: quote.quoteId,
        quoteHash: hashQuote(quote),
        buyerKey: buyer.publicKey,
        total: { amount: 99_000, currency: "IDR" },
        priceBasis: "indicative",
        order: false,
        payment: "none",
      },
    });
  });

  it("gives the same agreement id when the same request is repeated", async () => {
    const ids = await Promise.all([1, 2].map(async () => (await agree(accept(quote))).agreementId));
    expect(ids[0]).toMatch(/^[a-f0-9]{64}$/);
    expect(ids[1]).toBe(ids[0]);
  });

  it("enforces the buyer's signed spending limit on the server", async () => {
    const limit = (amount: number, currency = "IDR") => rejection(agree(accept(quote, { spendingLimit: { amount, currency } })));
    expect(await limit(98_999)).toBe("SPENDING_LIMIT_EXCEEDED");
    expect(await limit(99_000)).toBe("accepted");
    expect(await limit(1_000_000, "USD")).toBe("SPENDING_LIMIT_EXCEEDED");
    expect(await rejection(agree(accept(quote, { spendingLimit: { amount: "many", currency: "IDR" } })))).toBe("VALIDATION_FAILED");
    expect(await rejection(agree(accept(quote, { spendingLimit: undefined })))).toBe("VALIDATION_FAILED");
  });

  it("refuses a changed quote, a quote signed by someone else, and an expired quote", async () => {
    const changed = structuredClone(quote);
    changed.totals.total.amount += 1;
    expect(await rejection(agree(accept(changed), commerce, changed))).toBe("QUOTE_SIGNATURE_INVALID");
    const forged = await make({ signingKey: createTestKey().privateKey }).requestQuote({
      seller: "acmemail.example",
      offerId: "offer_start",
    });
    expect(await rejection(agree(accept(forged), commerce, forged))).toBe("QUOTE_SIGNATURE_INVALID");
    expect(await rejection(agree(accept(quote), make({ now: () => NOW + 3_600_000 })))).toBe("QUOTE_EXPIRED");
  });

  it("refuses an acceptance for another quote, from another key, or of another type", async () => {
    const other = createCompactSigner(createTestKey().privateKey);
    expect(await rejection(agree(accept(quote, { quoteHash: "0".repeat(64) })))).toBe("QUOTE_REQUEST_INVALID");
    expect(await rejection(agree(accept(quote, {}, other)))).toBe("QUOTE_REQUEST_INVALID");
    expect(await rejection(agree(accept(quote, { buyerKey: other.publicKey })))).toBe("QUOTE_REQUEST_INVALID");
    expect(await rejection(agree(accept(quote, { typ: "xvois-quote-receipt" })))).toBe("QUOTE_REQUEST_INVALID");
  });
});
