import { describe, expect, it } from "vitest";
import { parsePublishedOffers } from "../../lib/agent/offers.js";
import { NOW, offer } from "./fixtures.js";

function read(offers: unknown[]) {
  return parsePublishedOffers({ site: { url: "https://acmemail.example/" }, offers }, { host: "acmemail.example", now: NOW });
}

function price(value: Record<string, unknown>) {
  return read([offer({ price: { billingUnit: "once", tax: { included: true }, ...value } })]).offers[0]?.priceText;
}

describe("published offers", () => {
  it("writes the price with its unit and never guesses the tax", () => {
    expect(read([offer()]).offers[0]).toMatchObject({ id: "offer_start", title: "Start", priceText: "IDR 99,000 per month" });
    expect(price({ priceType: "fixed", amount: { amount: 1999, currency: "USD" } })).toBe("USD 19.99 one-time, tax included");
    expect(price({ priceType: "from", minAmount: { amount: 5000, currency: "IDR" } })).toBe("From IDR 5,000 one-time, tax included");
    expect(price({ priceType: "range", minAmount: { amount: 5000, currency: "IDR" }, maxAmount: { amount: 9000, currency: "IDR" } })).toBe(
      "IDR 5,000 to IDR 9,000 one-time, tax included",
    );
    expect(price({ priceType: "quote_only" })).toBe("No public price. Ask the seller.");
  });

  it("reads tax and buyer fees from offer 0.2.0", () => {
    const base = { priceType: "fixed", amount: { amount: 99000, currency: "IDR" } };
    expect(price({ ...base, tax: { treatment: "excluded", ratePercent: 11 } })).toBe("IDR 99,000 one-time, 11% tax not included");
    expect(price({ ...base, tax: { treatment: "unknown" } })).toBe("IDR 99,000 one-time");
    expect(price({ ...base, tax: { treatment: "included" }, fees: [{ kind: "payment", label: "Payment fee", paidBy: "buyer" }] })).toBe(
      "IDR 99,000 one-time, tax included, plus fees: Payment fee",
    );
  });

  it("skips expired and malformed offers and counts them", () => {
    const result = read([
      offer(),
      offer({ id: "old", validUntil: "2026-12-23T00:00:00.000Z" }),
      offer({ id: "no-amount", price: { priceType: "fixed", billingUnit: "once" } }),
      offer({ id: "float", price: { priceType: "fixed", billingUnit: "once", amount: { amount: 1.5, currency: "IDR" } } }),
      offer({ id: "date", validUntil: "soon" }),
      "text",
    ]);
    expect(result.offers.map((item) => item.id)).toEqual(["offer_start"]);
    expect(result).toMatchObject({ expired: 1, invalid: 4 });
  });

  it("refuses a file that describes another site or has the wrong shape", () => {
    const options = { host: "acmemail.example", now: NOW };
    expect(() => parsePublishedOffers({ site: { url: "https://evil.example/" }, offers: [] }, options)).toThrow(/another site/);
    expect(() => parsePublishedOffers({ offers: [] }, options)).toThrow(/another site/);
    expect(() => parsePublishedOffers({ site: { url: "https://acmemail.example/" } }, options)).toThrow(/offers/);
  });
});
