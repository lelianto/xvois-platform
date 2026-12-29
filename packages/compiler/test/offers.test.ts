import { describe, expect, it } from "vitest";
import { OFFERS_SCHEMA_VERSION, offerSchema, parseOffer } from "../src/index.js";

const NOW = "2026-12-21T00:00:00.000Z";
const LATER = "2026-12-22T00:00:00.000Z";

function rawOffer(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: OFFERS_SCHEMA_VERSION,
    id: "offer_deluxe_room",
    revision: 1,
    kind: "booking",
    title: "Deluxe room",
    description: "One king bed, breakfast included.",
    price: {
      priceType: "fixed",
      billingUnit: "per_night",
      amount: { amount: 750000, currency: "IDR" },
      tax: { treatment: "included" },
    },
    availability: { state: "in_stock", checkedAt: NOW },
    terms: {},
    requestSchema: {
      type: "object",
      properties: { checkIn: { type: "string" }, nights: { type: "integer" } },
      required: ["checkIn"],
    },
    capabilityId: "read_rooms",
    source: { adapter: "schema_org", url: "https://hotel.example/rooms", sourceKey: "room-deluxe" },
    evidence: [{ type: "page", url: "https://hotel.example/rooms", locator: "jsonld:Product", note: "Room price.", observedAt: NOW }],
    confidence: 0.9,
    observedAt: NOW,
    validUntil: LATER,
    status: "discovered",
    ...overrides,
  };
}

function issues(input: unknown): string[] {
  const result = offerSchema.safeParse(input);
  if (result.success) return [];
  return result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
}

describe("offer schema", () => {
  it("parses a complete fixed offer", () => {
    const offer = parseOffer(rawOffer());
    expect(offer.id).toBe("offer_deluxe_room");
    expect(offer.price.amount).toEqual({ amount: 750000, currency: "IDR" });
    expect(offer.status).toBe("discovered");
    expect(offer.evidence).toHaveLength(1);
    expect(offer.source.adapter).toBe("schema_org");
  });

  it("defaults terms.notes to an empty list and requestSchema to an empty object", () => {
    const offer = parseOffer(rawOffer({ requestSchema: undefined }));
    expect(offer.terms.notes).toEqual([]);
    expect(offer.requestSchema).toEqual({});
  });

  it("gives each parse its own default objects", () => {
    const first = parseOffer(rawOffer({ requestSchema: undefined }));
    const second = parseOffer(rawOffer({ requestSchema: undefined }));
    first.terms.notes.push("mutated");
    first.requestSchema.type = "string";
    expect(second.terms.notes).toEqual([]);
    expect(second.requestSchema).toEqual({});
  });

  it("accepts from, range, and quote_only price shapes", () => {
    const from = parseOffer(
      rawOffer({
        price: {
          priceType: "from",
          billingUnit: "per_night",
          minAmount: { amount: 500000, currency: "IDR" },
          tax: { treatment: "excluded", ratePercent: 11 },
        },
      }),
    );
    expect(from.price.priceType).toBe("from");
    expect(from.price.minAmount?.amount).toBe(500000);

    const range = parseOffer(
      rawOffer({
        price: {
          priceType: "range",
          billingUnit: "per_hour",
          minAmount: { amount: 100000, currency: "IDR" },
          maxAmount: { amount: 250000, currency: "IDR" },
          tax: { treatment: "included" },
        },
      }),
    );
    expect(range.price.maxAmount?.amount).toBe(250000);

    const quoteOnly = parseOffer(
      rawOffer({
        price: { priceType: "quote_only", billingUnit: "once", tax: { treatment: "unknown" } },
      }),
    );
    expect(quoteOnly.price.priceType).toBe("quote_only");
    expect(quoteOnly.price.amount).toBeUndefined();
  });

  it("enforces price rules per price type", () => {
    expect(issues(rawOffer({ price: { priceType: "fixed", billingUnit: "once", tax: { treatment: "included" } } }))).toContainEqual(
      expect.stringContaining("fixed offer requires amount"),
    );
    expect(
      issues(
        rawOffer({
          price: {
            priceType: "fixed",
            billingUnit: "once",
            amount: { amount: 1000, currency: "IDR" },
            minAmount: { amount: 1000, currency: "IDR" },
            tax: { treatment: "included" },
          },
        }),
      ),
    ).toContainEqual(expect.stringContaining("must not set minAmount"));
    expect(issues(rawOffer({ price: { priceType: "from", billingUnit: "once", tax: { treatment: "included" } } }))).toContainEqual(
      expect.stringContaining("from offer requires minAmount"),
    );
    expect(
      issues(
        rawOffer({
          price: {
            priceType: "from",
            billingUnit: "once",
            amount: { amount: 1000, currency: "IDR" },
            minAmount: { amount: 1000, currency: "IDR" },
            tax: { treatment: "included" },
          },
        }),
      ),
    ).toContainEqual(expect.stringContaining("from offer must not set amount"));
    expect(
      issues(
        rawOffer({
          price: {
            priceType: "range",
            billingUnit: "once",
            minAmount: { amount: 1000, currency: "IDR" },
            tax: { treatment: "included" },
          },
        }),
      ),
    ).toContainEqual(expect.stringContaining("range offer requires maxAmount"));
    expect(
      issues(
        rawOffer({
          price: {
            priceType: "range",
            billingUnit: "once",
            minAmount: { amount: 2000, currency: "IDR" },
            maxAmount: { amount: 1000, currency: "IDR" },
            tax: { treatment: "included" },
          },
        }),
      ),
    ).toContainEqual(expect.stringContaining("minAmount must not be greater than maxAmount"));
    expect(
      issues(
        rawOffer({
          price: {
            priceType: "quote_only",
            billingUnit: "once",
            amount: { amount: 1000, currency: "IDR" },
            tax: { treatment: "included" },
          },
        }),
      ),
    ).toContainEqual(expect.stringContaining("quote_only offer must not set amount"));
  });

  it("rejects mixed currencies, negative amounts, and non-integer money", () => {
    expect(
      issues(
        rawOffer({
          price: {
            priceType: "range",
            billingUnit: "once",
            minAmount: { amount: 1000, currency: "IDR" },
            maxAmount: { amount: 1000, currency: "USD" },
            tax: { treatment: "included" },
          },
        }),
      ),
    ).toContainEqual(expect.stringContaining("one currency"));
    expect(
      issues(
        rawOffer({
          price: {
            priceType: "fixed",
            billingUnit: "once",
            amount: { amount: -1000, currency: "IDR" },
            tax: { treatment: "included" },
          },
        }),
      ),
    ).toContainEqual(expect.stringContaining("must not be negative"));
    expect(
      issues(
        rawOffer({
          price: {
            priceType: "fixed",
            billingUnit: "once",
            amount: { amount: 10.5, currency: "IDR" },
            tax: { treatment: "included" },
          },
        }),
      ),
    ).not.toEqual([]);
    expect(
      issues(
        rawOffer({
          price: {
            priceType: "fixed",
            billingUnit: "once",
            amount: { amount: 2 ** 53, currency: "IDR" },
            tax: { treatment: "included" },
          },
        }),
      ),
    ).not.toEqual([]);
    expect(
      issues(
        rawOffer({
          price: {
            priceType: "fixed",
            billingUnit: "once",
            amount: { amount: 1000, currency: "idr" },
            tax: { treatment: "included" },
          },
        }),
      ),
    ).not.toEqual([]);
    expect(
      issues(
        rawOffer({
          price: {
            priceType: "fixed",
            billingUnit: "once",
            amount: { amount: 1000, currency: "IDR" },
            tax: { treatment: "included", ratePercent: 150 },
          },
        }),
      ),
    ).not.toEqual([]);
  });

  it("requires validUntil to be after observedAt", () => {
    expect(issues(rawOffer({ validUntil: NOW }))).toContainEqual(expect.stringContaining("validUntil must be after observedAt"));
    expect(issues(rawOffer({ validUntil: "2026-12-20T00:00:00.000Z" }))).toContainEqual(
      expect.stringContaining("validUntil must be after observedAt"),
    );
  });

  it("validates id, timestamps, evidence, confidence, and status", () => {
    expect(issues(rawOffer({ id: "Offer-Deluxe" }))).not.toEqual([]);
    expect(issues(rawOffer({ id: "a".repeat(65) }))).not.toEqual([]);
    expect(issues(rawOffer({ observedAt: "not-a-date" }))).not.toEqual([]);
    expect(issues(rawOffer({ evidence: [] }))).not.toEqual([]);
    expect(issues(rawOffer({ confidence: 1.5 }))).not.toEqual([]);
    expect(issues(rawOffer({ status: "expired" }))).not.toEqual([]);
    expect(issues(rawOffer({ status: "owner_confirmed" }))).toEqual([]);
    expect(issues(rawOffer({ revision: 0 }))).not.toEqual([]);
  });
});
