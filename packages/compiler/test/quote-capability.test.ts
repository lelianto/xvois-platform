import { describe, expect, it } from "vitest";
import { OFFERS_SCHEMA_VERSION, parseOffer, type Offer } from "../src/index.js";
import { buildQuoteCapabilities, buildQuoteCapability, quoteCapabilityId } from "../src/index.js";

const NOW = "2026-12-21T00:00:00.000Z";

function makeOffer(id = "offer_day_pass", overrides: Record<string, unknown> = {}): Offer {
  return parseOffer({
    schemaVersion: OFFERS_SCHEMA_VERSION,
    id,
    revision: 1,
    kind: "product",
    title: "Day pass",
    description: "One day at the harbor.",
    price: { priceType: "fixed", billingUnit: "once", amount: { amount: 1000, currency: "USD" }, tax: { treatment: "unknown" } },
    availability: { state: "in_stock", checkedAt: NOW },
    terms: {},
    requestSchema: {},
    source: { adapter: "schema_org", url: "https://shop.example/", sourceKey: "DAY-1" },
    evidence: [{ type: "page", url: "https://shop.example/", locator: "jsonld:Product", note: "Price.", observedAt: NOW }],
    confidence: 0.9,
    observedAt: NOW,
    validUntil: "2099-01-01T00:00:00.000Z",
    status: "discovered",
    ...overrides,
  });
}

describe("quote capability builder", () => {
  it("uses offer_pricer for a fixed offer with no request properties", () => {
    const capability = buildQuoteCapability(makeOffer());
    expect(capability).toMatchObject({
      id: "quote_offer_day_pass",
      riskLevel: "low",
      inputSchema: {},
      outputSchema: { $ref: "xvois://quote/0.2.0" },
      invocation: { kind: "quote", offerId: "offer_day_pass" },
      execution: { adapter: "offer_pricer" },
      permissions: [{ scope: "site:quote", requiresApproval: false }],
    });
    expect(capability.evidence.length).toBeGreaterThan(0);
  });

  it("uses owner_handler when requestSchema has properties or the price is not fixed", () => {
    const withRequest = buildQuoteCapability(
      makeOffer("offer_booking", {
        requestSchema: { type: "object", properties: { checkIn: { type: "string" } }, required: ["checkIn"] },
      }),
    );
    expect(withRequest.inputSchema.properties?.checkIn?.type).toBe("string");
    expect(withRequest.execution.adapter).toBe("owner_handler");

    for (const price of [
      { priceType: "from", billingUnit: "once", minAmount: { amount: 500, currency: "USD" }, tax: { treatment: "unknown" } },
      {
        priceType: "range",
        billingUnit: "once",
        minAmount: { amount: 500, currency: "USD" },
        maxAmount: { amount: 900, currency: "USD" },
        tax: { treatment: "unknown" },
      },
      { priceType: "quote_only", billingUnit: "once", tax: { treatment: "unknown" } },
    ]) {
      const capability = buildQuoteCapability(makeOffer("offer_other", { price }));
      expect(capability.execution.adapter).toBe("owner_handler");
    }
  });

  it("truncates long capability ids and skips disabled offers in a batch", () => {
    const longId = `offer_${"a".repeat(60)}`;
    expect(quoteCapabilityId(longId).length).toBeLessThanOrEqual(64);
    expect(quoteCapabilityId(longId)).toMatch(/^[a-z][a-z0-9_]*$/);

    const caps = buildQuoteCapabilities([makeOffer("offer_b"), makeOffer("offer_disabled", { status: "disabled" }), makeOffer("offer_a")]);
    expect(caps.map((capability) => capability.id)).toEqual(["quote_offer_a", "quote_offer_b"]);
  });
});
