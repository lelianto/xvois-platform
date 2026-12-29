import { describe, expect, it } from "vitest";
import { MandateService, mandateLimitReasons, signMandate, utcMonth, verifyMandateSignature, type Mandate } from "../src/index.js";
import { createCompactSigner } from "@xvois/trust";
import { BUYER, draftQuote, HUMAN, makeKey, makeWorld, mandateTerms, START, type QuoteOverrides } from "./helpers.js";

const signature = { alg: "ed25519", keyId: "seller-1", value: "x" } as const;
const NONE = { amount: 0, currency: "IDR" };

function reasons(terms: Partial<Mandate> = {}, quote: QuoteOverrides = {}, used = 0, now = START): string[] {
  const mandate: Mandate = { ...mandateTerms(), signature, ...terms };
  return mandateLimitReasons(mandate, { quote: { ...draftQuote(quote), signature }, used: { ...NONE, amount: used }, now });
}

describe("mandate signature", () => {
  it("verifies with the person's key and fails for any other key or changed field", async () => {
    const person = makeKey();
    const mandate = await signMandate(mandateTerms(), createCompactSigner(person.privateKey, "person-1"));
    expect(mandate.signature).toMatchObject({ alg: "ed25519", keyId: "person-1" });
    expect(verifyMandateSignature(mandate, person.publicKey)).toBe(true);
    expect(verifyMandateSignature(mandate, makeKey().publicKey)).toBe(false);
    const changes: Array<Partial<Mandate>> = [
      { id: "other" },
      { buyerId: "buyer-2" },
      { maxPerOrder: { amount: 150_001, currency: "IDR" } },
      { maxPerMonth: { amount: 250_000, currency: "USD" } },
      { allowedSellers: ["*"] },
      { allowedOffers: ["*"] },
      { issuedAt: "2026-01-01T00:00:00.000Z" },
      { expiresAt: "2028-01-01T00:00:00.000Z" },
      { signature: { ...mandate.signature, value: "" } },
    ];
    for (const change of changes)
      expect(verifyMandateSignature({ ...mandate, ...change }, person.publicKey), JSON.stringify(change)).toBe(false);
  });
});

describe("mandate limits", () => {
  it("covers a quote inside every limit, up to and including each cap", () => {
    expect(reasons()).toEqual([]);
    expect(reasons({}, { total: 150_000 }, 100_000)).toEqual([]);
  });

  it.each([
    ["per order", {}, { total: 150_001 }, 0],
    ["per month", {}, { total: 100_000 }, 150_001],
    ["currency", {}, { currency: "USD" }, 0],
    ["seller", {}, { domain: "other.example" }, 0],
    ["offer", {}, { offerId: "season_pass" }, 0],
    ["no sellers", { allowedSellers: [] }, {}, 0],
    ["no offers", { allowedOffers: [] }, {}, 0],
    ["indicative quote", {}, { priceBasis: "indicative" as const }, 0],
  ])("does not cover an order outside the %s limit", (_name, terms, quote, used) => {
    expect(reasons(terms, quote, used)).toHaveLength(1);
  });

  it("covers any seller or offer only when the person signed a wildcard", () => {
    expect(reasons({ allowedSellers: ["*"], allowedOffers: ["*"] }, { domain: "other.example", offerId: "season_pass" })).toEqual([]);
  });

  it("does not cover an order before it is issued or from the moment it expires", () => {
    expect(reasons({}, {}, 0, "2026-12-31T23:59:59.999Z")).toHaveLength(1);
    expect(reasons({}, {}, 0, "2027-06-01T00:00:00.000Z")).toHaveLength(1);
  });

  it("names months in UTC", () => {
    expect(utcMonth("2027-01-31T23:59:59.999Z")).toBe("2027-01");
    expect(utcMonth("2027-02-01T06:59:00.000+07:00")).toBe("2027-01");
  });
});

describe("MandateService", () => {
  function setup() {
    const world = makeWorld();
    const mandates = new MandateService({
      store: world.store,
      now: world.clock.now,
      publicKeyFor: async ({ keyId }) => (keyId === "person-1" ? world.personKey.publicKey : undefined),
    });
    return { ...world, mandates };
  }

  it("registers a signed mandate once and never replaces it", async () => {
    const { mandates, mandate } = setup();
    const signed = await mandate();
    expect(await mandates.register({ mandate: signed, humanId: HUMAN })).toEqual(signed);
    expect(await mandates.register({ mandate: signed, humanId: HUMAN })).toEqual(signed);
    const wider = await mandate({ maxPerOrder: { amount: 200_000, currency: "IDR" } });
    await expect(mandates.register({ mandate: wider, humanId: HUMAN })).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("refuses a mandate that no known person signed", async () => {
    const { mandates, mandate } = setup();
    const agentSigner = createCompactSigner(makeKey().privateKey, "person-1");
    const forged = await signMandate(mandateTerms(), agentSigner);
    const unknownKey = await signMandate(mandateTerms(), createCompactSigner(makeKey().privateKey, "nobody"));
    for (const bad of [forged, unknownKey, { ...(await mandate()), spent: 0 }, { ...(await mandate()), signature: undefined }, null]) {
      await expect(mandates.register({ mandate: bad, humanId: HUMAN })).rejects.toMatchObject({ code: "MANDATE_INVALID" });
    }
  });

  it("refuses terms that make no sense, and an agent acting as the person", async () => {
    const { mandates, mandate } = setup();
    const bad = [
      { maxPerOrder: { amount: 0, currency: "IDR" } },
      { maxPerMonth: { amount: -1, currency: "IDR" } },
      { maxPerMonth: { amount: 250_000, currency: "USD" } },
      { expiresAt: START },
      { allowedSellers: [] },
      { id: "a/b" },
      { id: ".." },
      { id: "__x__" },
    ];
    for (const terms of bad) {
      await expect(mandates.register({ mandate: await mandate(terms), humanId: HUMAN })).rejects.toMatchObject({ code: "MANDATE_INVALID" });
    }
    await expect(mandates.register({ mandate: await mandate(), humanId: BUYER })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("lets only the person who registered it revoke it", async () => {
    const { mandates, mandate, store } = setup();
    await mandates.register({ mandate: await mandate(), humanId: HUMAN });
    await expect(mandates.revoke({ mandateId: "mandate-1", humanId: "human-2" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(mandates.revoke({ mandateId: "missing", humanId: HUMAN })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(mandates.revoke({ mandateId: "a/b", humanId: HUMAN })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await mandates.revoke({ mandateId: "mandate-1", humanId: HUMAN });
    expect(await store.get("mandates", "mandate-1")).toMatchObject({ revokedAt: START });
  });
});
