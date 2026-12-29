import { describe, expect, it } from "vitest";
import { OFFERS_SCHEMA_VERSION, parseOffer, type Offer } from "@xvois/compiler";
import { offerFingerprint } from "../src/index.js";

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
      properties: { checkIn: { type: "string" } },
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

function offer(overrides: Record<string, unknown> = {}): Offer {
  return parseOffer(rawOffer(overrides));
}

function fp(overrides: Record<string, unknown> = {}): string {
  return offerFingerprint(offer(overrides));
}

const BASE = fp();

describe("offer fingerprint", () => {
  it("is a 64-character hex digest", () => {
    expect(BASE).toMatch(/^[a-f0-9]{64}$/);
  });

  it("matches a golden vector so a canonicalization change cannot pass silently", () => {
    expect(BASE).toBe("badac945f7d8ea7471e4285cf92f4b77894e7452d4c3354de7a76eb8c52d3249");
  });

  it("ignores key order", () => {
    const reordered = Object.fromEntries(Object.entries(offer()).reverse()) as Offer;
    expect(offerFingerprint(reordered)).toBe(BASE);
  });

  it("ignores status, revision, and bookkeeping fields", () => {
    expect(fp({ status: "verified", revision: 7 })).toBe(BASE);
    expect(fp({ description: "Rewritten copy." })).toBe(BASE);
    expect(fp({ confidence: 0.4 })).toBe(BASE);
    expect(fp({ capabilityId: "read_other" })).toBe(BASE);
    expect(fp({ observedAt: "2026-12-21T01:00:00.000Z", validUntil: "2026-12-25T00:00:00.000Z" })).toBe(BASE);
    expect(fp({ evidence: [{ type: "owner", note: "Owner confirmed.", observedAt: NOW }] })).toBe(BASE);
  });

  it("ignores availability changes so owner approval survives stock churn", () => {
    expect(fp({ availability: { state: "out_of_stock", checkedAt: "2026-12-21T02:00:00.000Z" } })).toBe(BASE);
    expect(fp({ availability: { state: "unknown", checkedAt: NOW } })).toBe(BASE);
  });

  it("ignores terms other than cancellation", () => {
    expect(
      fp({
        terms: {
          fulfillment: { mode: "onsite", estimateText: "Check-in 14:00" },
          notes: ["Breakfast included", "No pets"],
        },
      }),
    ).toBe(BASE);
  });

  it("changes when the price changes", () => {
    expect(
      fp({
        price: {
          priceType: "fixed",
          billingUnit: "per_night",
          amount: { amount: 800000, currency: "IDR" },
          tax: { treatment: "included" },
        },
      }),
    ).not.toBe(BASE);
    expect(
      fp({
        price: {
          priceType: "fixed",
          billingUnit: "per_night",
          amount: { amount: 750000, currency: "USD" },
          tax: { treatment: "included" },
        },
      }),
    ).not.toBe(BASE);
    expect(
      fp({
        price: {
          priceType: "fixed",
          billingUnit: "per_night",
          amount: { amount: 750000, currency: "IDR" },
          tax: { treatment: "excluded", ratePercent: 11 },
        },
      }),
    ).not.toBe(BASE);
    expect(
      fp({
        price: {
          priceType: "from",
          billingUnit: "per_night",
          minAmount: { amount: 750000, currency: "IDR" },
          tax: { treatment: "included" },
        },
      }),
    ).not.toBe(BASE);
    expect(
      fp({
        price: {
          priceType: "fixed",
          billingUnit: "once",
          amount: { amount: 750000, currency: "IDR" },
          tax: { treatment: "included" },
        },
      }),
    ).not.toBe(BASE);
  });

  it("changes when title, cancellation term, request shape, source, id, or kind changes", () => {
    expect(fp({ title: "Deluxe room (sea view)" })).not.toBe(BASE);
    expect(fp({ terms: { cancellation: "Free cancellation until 24 hours before check-in." } })).not.toBe(BASE);
    expect(
      fp({
        requestSchema: {
          type: "object",
          properties: { checkIn: { type: "string" }, guests: { type: "integer" } },
          required: ["checkIn"],
        },
      }),
    ).not.toBe(BASE);
    expect(fp({ source: { adapter: "schema_org", url: "https://hotel.example/rooms", sourceKey: "room-suite" } })).not.toBe(BASE);
    expect(fp({ source: { adapter: "schema_org", url: "https://hotel.example/en/rooms", sourceKey: "room-deluxe" } })).not.toBe(BASE);
    expect(fp({ id: "offer_deluxe_room_2" })).not.toBe(BASE);
    expect(fp({ kind: "product" })).not.toBe(BASE);
  });
});
