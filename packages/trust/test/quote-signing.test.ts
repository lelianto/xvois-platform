import { createHash, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { OFFERS_SCHEMA_VERSION, parseOffer, type Offer } from "@xvois/compiler";
import {
  createEd25519QuoteSigner,
  createHmacQuoteSigner,
  hashActionArguments,
  offerFingerprint,
  signQuote,
  signQuoteWithSecret,
  verifyQuote,
  type Quote,
} from "../src/index.js";

const SECRET = "workspace-signing-secret";
const ISSUED = "2026-12-21T00:00:00.000Z";
const VALID_UNTIL = "2026-12-21T00:15:00.000Z";
const NOW = "2026-12-21T00:05:00.000Z";

function makeOffer(id = "offer_day_pass"): Offer {
  return parseOffer({
    schemaVersion: OFFERS_SCHEMA_VERSION,
    id,
    revision: 1,
    kind: "product",
    title: "Day pass",
    description: "One day at the harbor.",
    price: { priceType: "fixed", billingUnit: "once", amount: { amount: 1000, currency: "USD" }, tax: { treatment: "unknown" } },
    availability: { state: "in_stock", checkedAt: ISSUED },
    terms: {},
    requestSchema: {},
    source: { adapter: "schema_org", url: "https://shop.example/", sourceKey: "DAY-1" },
    evidence: [{ type: "page", url: "https://shop.example/", locator: "jsonld:Product", note: "Price.", observedAt: ISSUED }],
    confidence: 0.9,
    observedAt: ISSUED,
    validUntil: "2099-01-01T00:00:00.000Z",
    status: "discovered",
  });
}

function draft(offer: Offer = makeOffer()): Omit<Quote, "signature"> {
  return {
    schemaVersion: "0.2.0",
    quoteId: "q_1234",
    issuedAt: ISSUED,
    validUntil: VALID_UNTIL,
    merchant: { domain: "shop.example", siteUrl: "https://shop.example/", name: "Harbor Shop", verified: true },
    offer: { id: offer.id, revision: offer.revision, fingerprint: offerFingerprint(offer), priceType: offer.price.priceType },
    request: { args: { quantity: 1 }, hash: hashActionArguments({ quantity: 1 }) },
    issuer: { name: "XVOIS", keyId: "unsigned" },
    priceBasis: "firm",
    basisReasons: [],
    lineItems: [
      {
        id: "item_1",
        label: "Day pass",
        kind: "item",
        billingUnit: "once",
        quantity: 1,
        unitAmount: { amount: 1000, currency: "USD" },
        amount: { amount: 1000, currency: "USD" },
      },
    ],
    totals: {
      subtotal: { amount: 1000, currency: "USD" },
      discount: { amount: 0, currency: "USD" },
      tax: { amount: 0, currency: "USD" },
      fees: { amount: 0, currency: "USD" },
      shipping: { amount: 0, currency: "USD" },
      total: { amount: 1000, currency: "USD" },
    },
    terms: { notes: [] },
    conditions: [],
  };
}

describe("quote signing and verification", () => {
  it("derives a deterministic key id and signs with base64url HMAC-SHA256", async () => {
    const signer = createHmacQuoteSigner(SECRET);
    const expectedKeyId = createHash("sha256").update(SECRET, "utf8").digest("hex").slice(0, 12);
    expect(signer.alg).toBe("hmac-sha256");
    expect(signer.keyId).toBe(expectedKeyId);

    const quote = await signQuote(draft(), signer);
    expect(quote.signature).toMatchObject({ alg: "hmac-sha256", keyId: expectedKeyId });
    expect(quote.signature.value).toMatch(/^[A-Za-z0-9_-]+$/);

    const again = await signQuote(draft(), signer);
    expect(again.signature.value).toBe(quote.signature.value);
  });

  it("verifies a signed quote and rejects a tampered total", async () => {
    const quote = await signQuoteWithSecret(draft(), SECRET);
    const verified = verifyQuote(quote, { now: NOW, publicKeyOrSecret: SECRET });
    expect(verified.valid).toBe(true);
    expect(verified.reasons).toEqual([]);
    expect(verified.quote).toEqual(quote);

    const tampered = structuredClone(quote);
    tampered.totals.total.amount = 1;
    const rejected = verifyQuote(tampered, { now: NOW, publicKeyOrSecret: SECRET });
    expect(rejected.valid).toBe(false);
    expect(rejected.quote).toBeUndefined();
    expect(rejected.reasons.join(" ")).toMatch(/signature/i);
  });

  it("rejects an expired quote and a future or reversed validity window", async () => {
    const quote = await signQuoteWithSecret(draft(), SECRET);
    const expired = verifyQuote(quote, { now: "2026-12-21T00:16:00.000Z", publicKeyOrSecret: SECRET });
    expect(expired.valid).toBe(false);
    expect(expired.reasons.join(" ")).toMatch(/expired/i);

    const atEdge = verifyQuote(quote, { now: VALID_UNTIL, publicKeyOrSecret: SECRET });
    expect(atEdge.valid).toBe(false);
  });

  it("checks every expected binding and never returns a partially trusted quote", async () => {
    const offer = makeOffer();
    const quote = await signQuoteWithSecret(draft(offer), SECRET);
    const base = { now: NOW, publicKeyOrSecret: SECRET };

    const ok = verifyQuote(quote, {
      ...base,
      expected: {
        offerId: "offer_day_pass",
        revision: 1,
        fingerprint: offerFingerprint(offer),
        domain: "shop.example",
        requestHash: hashActionArguments({ quantity: 1 }),
        totals: quote.totals,
      },
    });
    expect(ok.valid).toBe(true);

    const nested = verifyQuote(quote, {
      ...base,
      expected: {
        offer: { id: "offer_day_pass", revision: 1, fingerprint: offerFingerprint(offer) },
        merchant: { domain: "shop.example" },
        request: { hash: hashActionArguments({ quantity: 1 }) },
      },
    });
    expect(nested.valid).toBe(true);

    for (const [field, expected] of [
      ["offerId", "offer_other"],
      ["revision", 2],
      ["fingerprint", "a".repeat(64)],
      ["domain", "other.example"],
      ["requestHash", "b".repeat(64)],
      ["totals", { ...quote.totals, total: { amount: 1, currency: "USD" } }],
    ] as const) {
      const result = verifyQuote(quote, { ...base, expected: { [field]: expected } });
      expect(result.valid, field).toBe(false);
      expect(result.quote, field).toBeUndefined();
    }
  });

  it("rejects a quote presented for a different offer when expected binds the offer", async () => {
    const quote = await signQuoteWithSecret(draft(makeOffer("offer_a")), SECRET);
    const swapped = verifyQuote(quote, { now: NOW, publicKeyOrSecret: SECRET, expected: { offerId: "offer_b" } });
    expect(swapped.valid).toBe(false);
    expect(swapped.reasons.join(" ")).toMatch(/offer/i);
  });

  it("rejects an algorithm-swapped quote", async () => {
    const quote = await signQuoteWithSecret(draft(), SECRET);
    const swapped = structuredClone(quote);
    swapped.signature.alg = "ed25519";
    expect(verifyQuote(swapped, { now: NOW, publicKeyOrSecret: SECRET }).valid).toBe(false);
  });

  it("accepts a serialized token string and rejects malformed or wrong-key tokens", async () => {
    const quote = await signQuoteWithSecret(draft(), SECRET);
    const token = Buffer.from(JSON.stringify(quote), "utf8").toString("base64url");
    expect(verifyQuote(token, { now: NOW, publicKeyOrSecret: SECRET }).valid).toBe(true);
    expect(verifyQuote(JSON.stringify(quote), { now: NOW, publicKeyOrSecret: SECRET }).valid).toBe(true);
    expect(verifyQuote("not-a-quote", { now: NOW, publicKeyOrSecret: SECRET }).valid).toBe(false);
    expect(verifyQuote(quote, { now: NOW, publicKeyOrSecret: "wrong-secret" }).valid).toBe(false);
    expect(verifyQuote(quote, { now: NOW }).valid).toBe(false);
  });

  it("supports ed25519 signers and verification with the public key", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const signer = createEd25519QuoteSigner(privateKey, "merchant-key-1");
    expect(signer.alg).toBe("ed25519");
    const quote = await signQuote(draft(), signer);
    expect(quote.signature.alg).toBe("ed25519");
    expect(quote.signature.keyId).toBe("merchant-key-1");

    const verified = verifyQuote(quote, { now: NOW, publicKeyOrSecret: publicKey });
    expect(verified.valid).toBe(true);

    const tampered = structuredClone(quote);
    tampered.conditions.push("Added after signing");
    expect(verifyQuote(tampered, { now: NOW, publicKeyOrSecret: publicKey }).valid).toBe(false);
  });

  it("never accepts a public key as an HMAC secret", async () => {
    const { publicKey } = generateKeyPairSync("ed25519");
    const pem = publicKey.export({ format: "pem", type: "spki" }).toString();
    const raw = publicKey.export({ format: "jwk" }).x as string;
    const forgedWithPem = await signQuoteWithSecret(draft(), pem);
    expect(verifyQuote(forgedWithPem, { now: NOW, publicKeyOrSecret: pem }).valid).toBe(false);
    expect(verifyQuote(forgedWithPem, { now: NOW, publicKey: pem }).valid).toBe(false);
    expect(verifyQuote(await signQuoteWithSecret(draft(), raw), { now: NOW, publicKey: raw }).valid).toBe(false);
  });

  it("rejects an Ed25519 quote when a shared secret is expected", async () => {
    const { privateKey } = generateKeyPairSync("ed25519");
    const quote = await signQuote(draft(), createEd25519QuoteSigner(privateKey, "k"));
    expect(verifyQuote(quote, { now: NOW, secret: SECRET }).valid).toBe(false);
  });

  it("names the signing key as the issuer and rejects a quote that names another", async () => {
    const quote = await signQuoteWithSecret(draft(), SECRET, "key-1");
    expect(quote.issuer).toEqual({ name: "XVOIS", keyId: "key-1" });
    const renamed = structuredClone(quote);
    renamed.signature.keyId = "key-2";
    expect(verifyQuote(renamed, { now: NOW, secret: SECRET }).valid).toBe(false);
  });
});
