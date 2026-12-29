import { describe, expect, it } from "vitest";
import { extractOffers } from "../src/index.js";

/** Shapes of real price pages. A price for a year in advance that is written per month is never the monthly price. */
const page = (body: string) => `<!doctype html><html lang="en"><body><main>${body}</main></body></html>`;
const software = (offers: unknown[], body = "") =>
  page(
    `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "Product", name: "Team app", offers })}</script>${body}`,
  );
const spec = (value: Record<string, unknown>) => ({ "@type": "UnitPriceSpecification", priceCurrency: "USD", ...value });
const read = (html: string) =>
  extractOffers(html, "https://app.example/pricing").offers.map(({ title, price, terms }) =>
    price.priceType === "fixed"
      ? `${title}: ${price.amount?.amount} ${price.billingUnit}`
      : `${title}: ${price.priceType} (${terms.notes?.[0]})`,
  );
const ANNUAL = "the price is for a year in advance";

describe("a declared monthly price", () => {
  it("is read from its duration alone", () => {
    const offer = {
      "@type": "Offer",
      name: "Pro",
      price: 20,
      priceCurrency: "USD",
      priceSpecification: spec({ price: 20, billingDuration: "P1M" }),
    };
    expect(read(software([offer]))).toEqual(["Pro: 2000 per_month"]);
  });

  it("says for what one price is", () => {
    const user = { "@type": "QuantitativeValue", value: 1, unitText: "user" };
    const plan = (name: string, price: number, billingDuration: string) => ({
      "@type": "Offer",
      name,
      price,
      priceCurrency: "USD",
      priceSpecification: spec({ price, billingDuration, referenceQuantity: user }),
    });
    expect(read(software([plan("Monthly", 10, "P1M"), plan("Yearly", 96, "P1Y")])).sort()).toEqual([
      "Monthly · per user: 1000 per_month",
      `Yearly: quote_only (${ANNUAL})`,
    ]);
  });

  it("is chosen next to the price for a year, also when the page shows the lower one first", () => {
    const month = { "@type": "QuantitativeValue", value: 1, unitCode: "MON" };
    const offer = {
      "@type": "Offer",
      name: "Standard",
      price: 25,
      priceCurrency: "USD",
      priceSpecification: [
        spec({ price: 25, name: "Billed annually", unitText: "per user per month", referenceQuantity: month }),
        spec({ price: 30, name: "Billed monthly", unitText: "per user per month", referenceQuantity: month }),
      ],
    };
    expect(read(software([offer]))).toEqual(["Standard · per user: 3000 per_month"]);
  });

  it("needs the unit in the data when the page sells by seat", () => {
    const offer = (name: string, description?: string) => ({
      "@type": "Offer",
      name,
      priceSpecification: [
        spec({ price: "12", unitCode: "MON", ...(description ? { description } : {}) }),
        spec({ price: "9", unitCode: "ANN" }),
      ],
    });
    expect(read(software([offer("Basic", "Per seat, billed monthly"), offer("Team")], "<p>$9 seat / month</p>")).sort()).toEqual([
      "Basic · per seat: 1200 per_month",
      "Team: quote_only (the page sells by seat, and this price does not say so)",
    ]);
  });

  it("is refused when it is only for who pays a year", () => {
    const offer = {
      "@type": "Offer",
      name: "Basic",
      price: 10,
      priceCurrency: "USD",
      priceSpecification: spec({ price: 10, unitText: "per user per month, billed yearly" }),
    };
    expect(read(software([offer]))).toEqual([`Basic: quote_only (${ANNUAL})`]);
  });

  it.each([
    ["two monthly prices", [spec({ price: 10, billingDuration: "P1M" }), spec({ price: 12, billingDuration: "P1M" })], 10],
    ["another price on the offer", spec({ price: 12, billingDuration: "P1M" }), 10],
    ["a price for ten", spec({ price: 10, billingDuration: "P1M", referenceQuantity: { value: 10, unitText: "user" } }), 10],
  ])("is refused with %s", (_name, priceSpecification, price) => {
    expect(read(software([{ "@type": "Offer", name: "Pro", price, priceCurrency: "USD", priceSpecification }]))[0]).toMatch(/quote_only/);
  });
});

describe("a declared price without a period", () => {
  it.each(["<b>$10.99</b><p>Per user, per month billed annually</p>", "<i>Yearly</i><b>$10.99</b><p>per user/month</p>"])(
    "says that the page shows it for a year: %s",
    (shown) => {
      const offer = { "@type": "Offer", name: "Starter", price: 10.99, priceCurrency: "USD" };
      expect(read(software([offer], `<div><h3>Starter</h3>${shown}</div>`))).toEqual([`Starter: quote_only (${ANNUAL})`]);
    },
  );
});

describe("a visible monthly price", () => {
  const card = (name: string, price: string) => `<div><h2>${name}</h2>${price}</div>`;
  const cards = (...all: string[]) => page(`<div>${all.join("")}</div>`);

  it("keeps the unit that it is for", () => {
    expect(read(cards(card("Basic", "<b>$5</b><i>per user/month</i>"), card("Pro", "<b>$9</b><i>/seat per month</i>"))).sort()).toEqual([
      "Basic · per user: 500 per_month",
      "Pro · per seat: 900 per_month",
    ]);
  });

  it.each([
    ["the card", "<b>$5</b><i>per user/mo</i><i>,</i><i>billed annually</i>", ""],
    ["a chosen switch in the card", "<i>Yearly</i><b>$5</b><i>per user/month</i>", ""],
    ["a switch on the page", "<b>$5</b><i>per user/month</i>", "<button>Monthly</button><button>Yearly</button>"],
    ["one switch on the page", "<b>$5</b><i>per user/month</i>", "<label>Pay yearly</label>"],
    ["the card without a seat", "<b>$5</b><i>/month</i><p>when billed annually</p>", ""],
    ["a chosen switch in the card without a seat", "<i>Yearly</i><b>$5</b><i>/month</i>", ""],
    ["a switch on the page without a seat", "<b>$5</b><i>/month</i>", "<button>Monthly</button><button>Yearly</button>"],
    ["a switch on the page with the period apart", "<b>$5</b><p>For teams</p><i>per month</i>", "<label>Pay yearly</label>"],
  ])("is refused when %s speaks of a year", (_name, price, around) => {
    const offers = read(page(`${around}<div>${card("Basic", price)}${card("Pro", price)}</div>`));
    expect(offers.length).toBeGreaterThan(0);
    expect(offers.every((offer) => offer.includes("quote_only"))).toBe(true);
  });
});
