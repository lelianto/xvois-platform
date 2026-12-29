import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extractOffers, type Offer } from "../src/index.js";

const NOW = "2026-12-21T00:00:00.000Z";

interface ExpectedPrice {
  type: "fixed" | "from" | "range";
  amount?: number;
  min?: number;
  max?: number;
  currency: string;
  unit: string;
  tax?: "included" | "excluded";
}

interface CorpusEntry {
  text?: string;
  jsonld?: string | number;
  currency?: string;
  expect: "quote_only" | ExpectedPrice;
  /** A price card names what the price is for in its title, so it can read more than a table cell. */
  card?: ExpectedPrice;
}

const corpus = JSON.parse(readFileSync(new URL("../../../fixtures/offers/price-corpus.json", import.meta.url), "utf8")) as CorpusEntry[];

const escapeHtml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;");

function only(html: string): Offer | undefined {
  const { offers } = extractOffers(html, "https://shop.example/pricing", { now: NOW });
  expect(offers.length).toBeLessThanOrEqual(1);
  return offers[0];
}

function fromTable(text: string): Offer | undefined {
  return only(`<table><tr><th>Item</th><th>Price</th></tr><tr><td>Thing</td><td>${escapeHtml(text)}</td></tr></table>`);
}

function fromCard(text: string): Offer | undefined {
  return only(`<div data-package="thing"><h3>Thing</h3><span>${escapeHtml(text)}</span></div>`);
}

function fromJsonLd(price: unknown, currency = "USD"): Offer | undefined {
  const node = { "@type": "Product", name: "Thing", offers: { "@type": "Offer", price, priceCurrency: currency } };
  return only(`<script type="application/ld+json">${JSON.stringify(node)}</script>`);
}

function summarize(offer: Offer | undefined): unknown {
  if (!offer || offer.price.priceType === "quote_only") return "quote_only";
  const { price } = offer;
  return {
    type: price.priceType,
    ...(price.amount ? { amount: price.amount.amount } : {}),
    ...(price.minAmount ? { min: price.minAmount.amount } : {}),
    ...(price.maxAmount ? { max: price.maxAmount.amount } : {}),
    currency: (price.amount ?? price.minAmount)?.currency,
    unit: price.billingUnit,
    ...(price.tax.treatment === "unknown" ? {} : { tax: price.tax.treatment }),
  };
}

describe("price corpus", () => {
  it("holds at least 100 price texts", () => {
    expect(corpus.length).toBeGreaterThanOrEqual(100);
  });

  const texts = corpus.filter((entry) => entry.text !== undefined);
  it.each(texts)("table cell $text", ({ text, expect: expected }) => {
    expect(summarize(fromTable(text ?? ""))).toEqual(expected);
  });
  it.each(texts)("price card $text", ({ text, expect: expected, card }) => {
    expect(summarize(fromCard(text ?? ""))).toEqual(card ?? expected);
  });
  it.each(corpus.filter((entry) => entry.jsonld !== undefined))("JSON-LD $jsonld $currency", ({ jsonld, currency, expect: expected }) => {
    expect(summarize(fromJsonLd(jsonld, currency))).toEqual(expected);
  });
});
