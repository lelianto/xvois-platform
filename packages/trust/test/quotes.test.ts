import { describe, expect, it } from "vitest";
import { OFFERS_SCHEMA_VERSION, parseOffer, type Offer } from "@xvois/compiler";
import {
  hashActionArguments,
  offerFingerprint,
  parseQuote,
  quoteSchema,
  signQuoteWithSecret,
  validateQuote,
  type Quote,
  type QuoteValidationContext,
} from "../src/index.js";

const SECRET = "workspace-quote-secret";
const ISSUED = "2026-12-21T00:00:00.000Z";
const VALID_UNTIL = "2026-12-21T00:15:00.000Z";
const NOW = "2026-12-21T00:05:00.000Z";

function makeOffer(overrides: Record<string, unknown> = {}): Offer {
  return parseOffer({
    schemaVersion: OFFERS_SCHEMA_VERSION,
    id: "offer_day_pass",
    revision: 1,
    kind: "product",
    title: "Day pass",
    description: "One day at the harbor.",
    price: {
      priceType: "fixed",
      billingUnit: "once",
      amount: { amount: 1000, currency: "USD" },
      tax: { treatment: "unknown" },
    },
    availability: { state: "in_stock", checkedAt: ISSUED },
    terms: {},
    requestSchema: { type: "object", properties: {}, additionalProperties: false },
    source: { adapter: "schema_org", url: "https://shop.example/", sourceKey: "DAY-1" },
    evidence: [{ type: "page", url: "https://shop.example/", locator: "jsonld:Product", note: "Price.", observedAt: ISSUED }],
    confidence: 0.9,
    observedAt: ISSUED,
    validUntil: "2099-01-01T00:00:00.000Z",
    status: "discovered",
    ...overrides,
  });
}

function unsignedQuote(offer: Offer, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: "0.2.0",
    quoteId: "q_test_quote",
    issuedAt: ISSUED,
    validUntil: VALID_UNTIL,
    merchant: {
      domain: "shop.example",
      siteUrl: "https://shop.example/",
      name: "Harbor Shop",
      workspaceId: "ws_test",
      verified: true,
    },
    offer: {
      id: offer.id,
      revision: offer.revision,
      fingerprint: offerFingerprint(offer),
      priceType: offer.price.priceType,
    },
    request: {
      args: {},
      hash: hashActionArguments({}),
    },
    issuer: { name: "XVOIS", keyId: "0123456789ab" },
    priceBasis: "firm",
    basisReasons: [],
    lineItems: [
      {
        id: "item_1",
        label: "Day pass",
        kind: "item",
        billingUnit: "once",
        quantity: 2,
        unitAmount: { amount: 500, currency: "USD" },
        amount: { amount: 1000, currency: "USD" },
      },
      { id: "discount_1", label: "Member discount", kind: "discount", quantity: 1, amount: { amount: -25, currency: "USD" } },
      { id: "tax_1", label: "Tax", kind: "tax", quantity: 1, amount: { amount: 100, currency: "USD" } },
      {
        id: "fee_1",
        label: "Service fee",
        kind: "fee",
        quantity: 1,
        unitAmount: { amount: 50, currency: "USD" },
        amount: { amount: 50, currency: "USD" },
      },
      {
        id: "ship_1",
        label: "Shipping",
        kind: "shipping",
        quantity: 1,
        unitAmount: { amount: 25, currency: "USD" },
        amount: { amount: 25, currency: "USD" },
      },
    ],
    totals: {
      subtotal: { amount: 1000, currency: "USD" },
      discount: { amount: 25, currency: "USD" },
      tax: { amount: 100, currency: "USD" },
      fees: { amount: 50, currency: "USD" },
      shipping: { amount: 25, currency: "USD" },
      total: { amount: 1150, currency: "USD" },
    },
    terms: { cancellation: "Free cancellation until 24 hours before.", notes: [] },
    conditions: ["Pass is valid only on the selected date."],
    ...overrides,
  };
}

async function signedQuote(offer: Offer = makeOffer(), overrides: Record<string, unknown> = {}): Promise<Quote> {
  return signQuoteWithSecret(unsignedQuote(offer, overrides), SECRET);
}

function context(offer: Offer = makeOffer(), overrides: Partial<QuoteValidationContext> = {}): QuoteValidationContext {
  return { now: NOW, offer, secret: SECRET, ...overrides };
}

async function reasonsFor(quote: unknown, offer: Offer = makeOffer(), overrides: Partial<QuoteValidationContext> = {}): Promise<string[]> {
  const result = validateQuote(quote, context(offer, overrides));
  expect(result.valid).toBe(false);
  return result.reasons;
}

describe("quote schema", () => {
  it("parses a signed quote with defaults for optional lists", () => {
    const parsed = quoteSchema.parse({
      ...unsignedQuote(makeOffer()),
      signature: { alg: "hmac-sha256", keyId: "0123456789ab", value: "abc" },
    });
    expect(parsed.terms.notes).toEqual([]);
    expect(parsed.conditions).toEqual(["Pass is valid only on the selected date."]);
  });

  it("rejects missing required fields and malformed hashes", () => {
    expect(() => parseQuote({})).toThrow();
    expect(() =>
      parseQuote({
        ...unsignedQuote(makeOffer()),
        request: { args: {}, hash: "not-a-hash" },
        signature: { alg: "hmac-sha256", keyId: "k", value: "v" },
      }),
    ).toThrow();
  });
});

describe("validateQuote deterministic checks", () => {
  it("accepts a complete signed firm quote and returns its totals", async () => {
    const quote = await signedQuote();
    const offer = makeOffer();
    const result = validateQuote(quote, context(offer));
    expect(result).toEqual({ valid: true, reasons: [], totals: quote.totals });
  });

  it("check 1: rejects an invalid schema", async () => {
    const reasons = await reasonsFor({ schemaVersion: "0.1.0" });
    expect(reasons.some((reason) => /schema/i.test(reason))).toBe(true);
  });

  it("check 2: rejects mixed currencies anywhere in the quote", async () => {
    const offer = makeOffer();
    const quote = await signedQuote(offer, {
      lineItems: [
        ...(unsignedQuote(offer).lineItems as unknown[]),
        {
          id: "fee_eur",
          label: "EUR fee",
          kind: "fee",
          quantity: 1,
          unitAmount: { amount: 1, currency: "EUR" },
          amount: { amount: 1, currency: "EUR" },
        },
      ],
    });
    const reasons = await reasonsFor(quote, offer);
    expect(reasons.some((reason) => /currency/i.test(reason))).toBe(true);
  });

  it("check 3: rejects wrong line arithmetic and positive discounts", async () => {
    const offer = makeOffer();
    const badLine = await signedQuote(offer, {
      lineItems: [
        {
          id: "item_1",
          label: "Day pass",
          kind: "item",
          billingUnit: "once",
          quantity: 2,
          unitAmount: { amount: 500, currency: "USD" },
          amount: { amount: 999, currency: "USD" },
        },
      ],
    });
    expect((await reasonsFor(badLine, offer)).some((reason) => /line/i.test(reason))).toBe(true);

    const badDiscount = await signedQuote(offer, {
      lineItems: [
        {
          id: "item_1",
          label: "Day pass",
          kind: "item",
          billingUnit: "once",
          quantity: 2,
          unitAmount: { amount: 500, currency: "USD" },
          amount: { amount: 1000, currency: "USD" },
        },
        { id: "discount_1", label: "Discount", kind: "discount", quantity: 1, amount: { amount: 25, currency: "USD" } },
      ],
      totals: {
        subtotal: { amount: 1000, currency: "USD" },
        discount: { amount: 25, currency: "USD" },
        tax: { amount: 0, currency: "USD" },
        fees: { amount: 0, currency: "USD" },
        shipping: { amount: 0, currency: "USD" },
        total: { amount: 975, currency: "USD" },
      },
    });
    expect((await reasonsFor(badDiscount, offer)).some((reason) => /discount/i.test(reason))).toBe(true);

    const missingUnit = await signedQuote(offer, {
      lineItems: [
        { id: "item_1", label: "Day pass", kind: "item", billingUnit: "once", quantity: 1, amount: { amount: 1000, currency: "USD" } },
      ],
      totals: {
        subtotal: { amount: 1000, currency: "USD" },
        discount: { amount: 0, currency: "USD" },
        tax: { amount: 0, currency: "USD" },
        fees: { amount: 0, currency: "USD" },
        shipping: { amount: 0, currency: "USD" },
        total: { amount: 1000, currency: "USD" },
      },
    });
    expect((await reasonsFor(missingUnit, offer)).some((reason) => /unit amount/i.test(reason))).toBe(true);
  });

  it("check 4: rejects totals that disagree with the lines and non-positive totals", async () => {
    const offer = makeOffer();
    const quote = await signedQuote(offer, {
      totals: {
        subtotal: { amount: 1000, currency: "USD" },
        discount: { amount: 25, currency: "USD" },
        tax: { amount: 100, currency: "USD" },
        fees: { amount: 50, currency: "USD" },
        shipping: { amount: 25, currency: "USD" },
        total: { amount: 9999, currency: "USD" },
      },
    });
    expect((await reasonsFor(quote, offer)).some((reason) => /total/i.test(reason))).toBe(true);

    const zero = await signedQuote(offer, {
      lineItems: [
        {
          id: "item_1",
          label: "Free",
          kind: "item",
          billingUnit: "once",
          quantity: 1,
          unitAmount: { amount: 100, currency: "USD" },
          amount: { amount: 100, currency: "USD" },
        },
        { id: "discount_1", label: "Full discount", kind: "discount", quantity: 1, amount: { amount: -100, currency: "USD" } },
      ],
      totals: {
        subtotal: { amount: 100, currency: "USD" },
        discount: { amount: 100, currency: "USD" },
        tax: { amount: 0, currency: "USD" },
        fees: { amount: 0, currency: "USD" },
        shipping: { amount: 0, currency: "USD" },
        total: { amount: 0, currency: "USD" },
      },
    });
    expect((await reasonsFor(zero, offer)).some((reason) => /total/i.test(reason))).toBe(true);
  });

  it("check 5: enforces issuedAt <= validUntil and the TTL cap", async () => {
    const offer = makeOffer();
    const tooLong = await signedQuote(offer, {
      issuedAt: ISSUED,
      validUntil: "2026-12-21T02:00:00.000Z",
    });
    expect((await reasonsFor(tooLong, offer)).some((reason) => /ttl|validity/i.test(reason))).toBe(true);

    const reversed = await signedQuote(offer, {
      issuedAt: VALID_UNTIL,
      validUntil: ISSUED,
    });
    expect((await reasonsFor(reversed, offer)).some((reason) => /validUntil|time|after/i.test(reason))).toBe(true);

    const shortPolicy = await signedQuote(offer, { validUntil: "2026-12-21T00:15:00.000Z" });
    expect((await reasonsFor(shortPolicy, offer, { quoteTtlSeconds: 60 })).some((reason) => /ttl|validity/i.test(reason))).toBe(true);
  });

  it("check 6: rejects a quote paired with a different offer id even when an offer is supplied", async () => {
    const offer = makeOffer();
    const quote = await signedQuote(offer);
    const other = makeOffer({ id: "offer_other" });
    const reasons = await reasonsFor(quote, other);
    expect(reasons.some((reason) => /offer id/i.test(reason))).toBe(true);
  });

  it("check 6: binds to an installed, enabled, fresh, same-revision offer", async () => {
    const offer = makeOffer();
    const quote = await signedQuote(offer);
    expect((await reasonsFor(quote, offer, { offer: undefined })).some((reason) => /installed|not found/i.test(reason))).toBe(true);
    expect((await reasonsFor(quote, makeOffer({ status: "disabled" }))).some((reason) => /disabled/i.test(reason))).toBe(true);

    const staleOffer = makeOffer({ observedAt: "2019-12-31T00:00:00.000Z", validUntil: "2020-01-01T00:00:00.000Z" });
    expect((await reasonsFor(await signedQuote(staleOffer), staleOffer)).some((reason) => /stale/i.test(reason))).toBe(true);

    const changedRevision = makeOffer({ revision: 2 });
    expect((await reasonsFor(quote, changedRevision)).some((reason) => /revision|fingerprint/i.test(reason))).toBe(true);

    const changedPrice = makeOffer({
      price: { priceType: "fixed", billingUnit: "once", amount: { amount: 1200, currency: "USD" }, tax: { treatment: "unknown" } },
    });
    expect((await reasonsFor(quote, changedPrice)).some((reason) => /revision|fingerprint/i.test(reason))).toBe(true);
  });

  it("check 7: validates request args against requestSchema and checks the request hash", async () => {
    const offer = makeOffer({
      requestSchema: {
        type: "object",
        properties: { checkIn: { type: "string" } },
        required: ["checkIn"],
        additionalProperties: false,
      },
    });
    const base = unsignedQuote(offer, {
      request: { args: { checkIn: "2026-12-25" }, hash: hashActionArguments({ checkIn: "2026-12-25" }) },
    });
    const quote = await signQuoteWithSecret(base, SECRET);
    expect(validateQuote(quote, context(offer)).valid).toBe(true);

    const badSchema = await signedQuote(offer, {
      request: { args: { guests: 3 }, hash: hashActionArguments({ guests: 3 }) },
    });
    expect((await reasonsFor(badSchema, offer)).some((reason) => /request/i.test(reason))).toBe(true);

    const badHash = await signedQuote(offer, {
      request: { args: { checkIn: "2026-12-25" }, hash: hashActionArguments({ checkIn: "2026-12-26" }) },
    });
    expect((await reasonsFor(badHash, offer)).some((reason) => /hash/i.test(reason))).toBe(true);
  });

  it("check 8: allows an indicative fixed price, but only with a reason", async () => {
    const offer = makeOffer();
    const explained = await signedQuote(offer, { priceBasis: "indicative", basisReasons: ["Tax is not known."] });
    expect(validateQuote(explained, context(offer)).reasons).toEqual([]);
    const silent = await signedQuote(offer, { priceBasis: "indicative" });
    expect((await reasonsFor(silent, offer)).some((reason) => /basisReasons/.test(reason))).toBe(true);
    const contradictory = await signedQuote(offer, { priceBasis: "firm", basisReasons: ["Tax is not known."] });
    expect((await reasonsFor(contradictory, offer)).some((reason) => /firm/i.test(reason))).toBe(true);

    const fromOffer = makeOffer({
      price: {
        priceType: "from",
        billingUnit: "once",
        minAmount: { amount: 500, currency: "USD" },
        tax: { treatment: "unknown" },
      },
    });
    const indicative = await signedQuote(fromOffer, {
      offer: {
        id: fromOffer.id,
        revision: fromOffer.revision,
        fingerprint: offerFingerprint(fromOffer),
        priceType: fromOffer.price.priceType,
      },
      priceBasis: "indicative",
      basisReasons: ["The seller sets the final price."],
      totals: {
        subtotal: { amount: 1000, currency: "USD" },
        discount: { amount: 25, currency: "USD" },
        tax: { amount: 100, currency: "USD" },
        fees: { amount: 50, currency: "USD" },
        shipping: { amount: 25, currency: "USD" },
        total: { amount: 1150, currency: "USD" },
      },
    });
    expect(validateQuote(indicative, context(fromOffer)).valid).toBe(true);
  });

  it("check 9: enforces the offer floor and ceiling", async () => {
    const rangeOffer = makeOffer({
      price: {
        priceType: "range",
        billingUnit: "once",
        minAmount: { amount: 1200, currency: "USD" },
        maxAmount: { amount: 1400, currency: "USD" },
        tax: { treatment: "unknown" },
      },
    });
    const quote = await signedQuote(rangeOffer);
    const reasons = await reasonsFor(quote, rangeOffer);
    expect(reasons.some((reason) => /floor|minimum/i.test(reason))).toBe(true);

    const upper = makeOffer({
      price: {
        priceType: "range",
        billingUnit: "once",
        minAmount: { amount: 100, currency: "USD" },
        maxAmount: { amount: 1000, currency: "USD" },
        tax: { treatment: "unknown" },
      },
    });
    const above = await signedQuote(upper);
    expect((await reasonsFor(above, upper)).some((reason) => /ceiling|maximum/i.test(reason))).toBe(true);
  });

  it("check 4: agrees with multiple discount lines", async () => {
    const offer = makeOffer();
    const quote = await signedQuote(offer, {
      lineItems: [
        {
          id: "item_1",
          label: "Day pass",
          kind: "item",
          billingUnit: "once",
          quantity: 2,
          unitAmount: { amount: 500, currency: "USD" },
          amount: { amount: 1000, currency: "USD" },
        },
        { id: "discount_1", label: "Member discount", kind: "discount", quantity: 1, amount: { amount: -25, currency: "USD" } },
        { id: "discount_2", label: "Promo discount", kind: "discount", quantity: 1, amount: { amount: -50, currency: "USD" } },
      ],
      totals: {
        subtotal: { amount: 1000, currency: "USD" },
        discount: { amount: 75, currency: "USD" },
        tax: { amount: 0, currency: "USD" },
        fees: { amount: 0, currency: "USD" },
        shipping: { amount: 0, currency: "USD" },
        total: { amount: 925, currency: "USD" },
      },
    });
    expect(validateQuote(quote, context(offer))).toMatchObject({ valid: true, reasons: [] });
  });

  it("rejects an expired quote exactly at validUntil when now is given", async () => {
    const offer = makeOffer();
    const quote = await signedQuote(offer);
    expect(validateQuote(quote, context(offer, { now: VALID_UNTIL })).valid).toBe(false);
  });

  it("check 10: rejects a tampered quote and a missing verification key", async () => {
    const offer = makeOffer();
    const quote = await signedQuote(offer);
    const tampered = structuredClone(quote);
    tampered.totals.total.amount += 1;
    expect((await reasonsFor(tampered, offer)).some((reason) => /signature/i.test(reason))).toBe(true);
    const noKey = validateQuote(quote, { now: NOW, offer });
    expect(noKey.valid).toBe(false);
    expect(noKey.reasons.some((reason) => /signature|key/i.test(reason))).toBe(true);
  });

  it("rejects an expired quote when now is given", async () => {
    const offer = makeOffer();
    const quote = await signedQuote(offer, { validUntil: "2026-12-21T00:06:00.000Z" });
    expect((await reasonsFor(quote, offer, { now: "2026-12-21T00:07:00.000Z" })).some((reason) => /expired/i.test(reason))).toBe(true);
  });
});
