import { describe, expect, it } from "vitest";
import { extractOffers } from "../src/index.js";

const NOW = "2026-12-23T00:00:00.000Z";

interface PageInput {
  type?: string;
  offer?: Record<string, unknown>;
  body?: string;
}

function read({ type = "SoftwareApplication", offer = {}, body = "" }: PageInput) {
  const data = { "@type": type, name: "App", offers: [{ "@type": "Offer", name: "Pro", price: "19", priceCurrency: "USD", ...offer }] };
  const html = `<html><body><script type="application/ld+json">${JSON.stringify(data)}</script>${body}</body></html>`;
  const { offers, notes } = extractOffers(html, "https://app.example/pricing", { now: NOW });
  return { offers, notes, pro: offers.find((offer) => offer.title === "Pro") };
}

const card = (price: string, extra = "") =>
  `<article><div><h3>Pro</h3><div><span>${price}</span></div><p>For steady work. ${extra}</p></div></article>`;

describe("billing period of a JSON-LD price", () => {
  it("does not call a software price one-time when no period is stated", () => {
    const { pro, notes } = read({});
    expect(pro?.price.priceType).toBe("quote_only");
    expect(pro?.price.amount).toBeUndefined();
    expect(notes.join(" ")).toContain("the billing period is not clear");
  });

  it("takes the period from the visible card with the same name and price", () => {
    const { offers, pro } = read({ body: card("$19</span><span>/ month") });
    expect(offers).toHaveLength(1);
    expect(pro).toMatchObject({
      kind: "service",
      price: { priceType: "fixed", billingUnit: "per_month", amount: { amount: 1900, currency: "USD" } },
    });
  });

  it("ignores a visible card with another price", () => {
    expect(read({ body: card("$29</span><span>/ month") }).pro?.price.priceType).toBe("quote_only");
  });

  it("refuses a period that an offer cannot express, for any type", () => {
    for (const type of ["SoftwareApplication", "Product"]) {
      expect(read({ type, body: card("$19</span><span>/ year") }).pro?.price.priceType).toBe("quote_only");
    }
  });

  it("refuses when the page states two periods for one price", () => {
    const body = card("$19</span><span>/ month") + card("$19</span><span>/ hour");
    expect(read({ body }).pro?.price.priceType).toBe("quote_only");
  });

  it("refuses a product whose own text speaks of a period", () => {
    expect(read({ type: "Product", offer: { description: "350,000 messages per month" } }).pro?.price.priceType).toBe("quote_only");
  });

  it("keeps a price that is clearly paid once", () => {
    const once = { priceType: "fixed", billingUnit: "once", amount: { amount: 1900, currency: "USD" } };
    expect(read({ type: "Product" }).pro?.price).toMatchObject(once);
    expect(read({ offer: { description: "One-time payment" } }).pro?.price).toMatchObject(once);
    expect(read({ body: card("$19", "Lifetime license.") }).pro?.price).toMatchObject(once);
  });

  it("keeps a period stated in the JSON-LD", () => {
    const offer = { priceSpecification: { "@type": "UnitPriceSpecification", price: "19", billingDuration: "P1M", unitText: "month" } };
    expect(read({ offer }).pro?.price).toMatchObject({ priceType: "fixed", billingUnit: "per_month" });
  });

  it("keeps a free plan", () => {
    expect(read({ offer: { price: "0" } }).pro?.price).toMatchObject({ priceType: "fixed", amount: { amount: 0, currency: "USD" } });
  });

  it("requires evidence of billing for software described as a product", () => {
    expect(read({ type: "Product", offer: { description: "Software plan for up to 1000 subscribers" } }).pro?.price.priceType).toBe(
      "quote_only",
    );
  });

  it("does not turn a monthly subscription with a one-time setup fee into a one-time price", () => {
    const offer = { description: "$19/month plus a one-time $79 setup fee." };
    const { pro } = read({ offer });
    expect(pro?.price.priceType).toBe("quote_only");
    expect(pro?.terms.notes).toContain("the page describes both recurring and one-time charges");
  });

  it("does not call a volume and promotion range a one-time price", () => {
    const offer = {
      price: null,
      lowPrice: 13,
      highPrice: 385,
      offers: [{ price: 13, eligibleQuantity: { value: 500 }, priceSpecification: { unitCode: "MON", billingDuration: 12 } }],
    };
    expect(read({ type: "Product", offer }).pro?.price.priceType).toBe("quote_only");
  });
});
