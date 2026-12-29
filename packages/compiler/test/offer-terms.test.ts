import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extractOffers, parseOffer, type Offer } from "../src/index.js";

const NOW = "2026-12-21T00:00:00.000Z";

function fixture(name: string): string {
  return readFileSync(new URL(`../../../fixtures/offers/${name}`, import.meta.url), "utf8");
}

function offersOf(html: string, url = "https://shop.example/pricing"): Offer[] {
  return extractOffers(html, url, { now: NOW }).offers;
}

function priceOf(html: string, url?: string): Offer["price"] | undefined {
  const offers = offersOf(html, url);
  expect(offers).toHaveLength(1);
  return offers[0]?.price;
}

const card = (inner: string, page = "") => `<div data-package="pro"><h3>Pro</h3>${inner}</div>${page}`;
const sentence = (text: string) => priceOf(card("<span>Rp 99.000</span>", `<p>${text}</p>`));

describe("tax and fee sentences", () => {
  it.each([
    ["acmemail pricing page", "price-cards.html", "Payment provider fees"],
    ["Indonesian copy", "acmemail-id.html", "Biaya penyedia pembayaran"],
  ])("marks every offer on the %s as excluded with a buyer-paid fee and no amount", (_name, file, label) => {
    const offers = offersOf(fixture(file)).filter((offer) => offer.price.priceType === "fixed");
    expect(offers).toHaveLength(3);
    for (const offer of offers) {
      expect(offer.price.tax).toEqual({ treatment: "excluded" });
      expect(offer.price.fees).toEqual([{ kind: "payment_provider", label, paidBy: "buyer" }]);
    }
  });

  it.each([
    ["All prices are exclusive of VAT.", { treatment: "excluded" }],
    ["Prices do not include tax.", { treatment: "excluded" }],
    ["Taxes are not included.", { treatment: "excluded" }],
    ["Excl. 11% VAT.", { treatment: "excluded", ratePercent: 11 }],
    ["Harga belum termasuk PPN 11%.", { treatment: "excluded", ratePercent: 11 }],
    ["Prices include VAT.", { treatment: "included" }],
    ["Harga sudah termasuk pajak.", { treatment: "included" }],
    ["All taxes are included.", { treatment: "included" }],
  ])("reads %s", (text, tax) => {
    expect(sentence(text)?.tax).toEqual(tax);
  });

  it.each([
    "Do prices include VAT?",
    "Plans include tax reports.",
    "Prices include VAT for EU customers.",
    "Prices do not yet include tax.",
    "Prices never include tax.",
    "Taxes and fees may apply.",
    "We help you with tax.",
    "Prices include VAT. Prices exclude VAT.",
  ])("does not promise that tax is included: %s", (text) => {
    expect(sentence(text)?.tax.treatment).not.toBe("included");
  });

  it("records a fee the seller covers", () => {
    expect(sentence("Prices include taxes and payment fees.")).toMatchObject({
      tax: { treatment: "included" },
      fees: [{ kind: "payment_provider", paidBy: "seller" }],
    });
  });

  it("keeps wording inside one card away from the other cards", () => {
    const offers = offersOf(`<div data-package="a"><h3>A</h3><span>Rp 99.000</span><span>Termasuk PPN</span></div>
      <div data-package="b"><h3>B</h3><span>Rp 50.000</span></div>`);
    expect(offers.map((offer) => [offer.title, offer.price.tax.treatment])).toEqual([
      ["A", "included"],
      ["B", "unknown"],
    ]);
  });

  it("leaves the tax unknown when the page contradicts the JSON-LD", () => {
    const node = {
      "@type": "Product",
      name: "Pass",
      offers: { price: "10", priceCurrency: "USD", valueAddedTaxIncluded: true },
    };
    const html = `<script type="application/ld+json">${JSON.stringify(node)}</script><p>Prices exclude VAT.</p>`;
    expect(priceOf(html)?.tax).toEqual({ treatment: "unknown" });
  });
});

describe("prices split over markup", () => {
  const quoteOnly = [
    ["superscript cents", "<span>$9<sup>99</sup></span>"],
    ["footnote mark", "<span>$99<sup>1</sup></span>"],
    ["split thousands", "<span>Rp 99</span><span>.000</span>"],
    ["separate multiplier", "<span>$1.5</span><span>M</span>"],
    ["annual billing", "<strong>$49</strong><span>/ month, billed annually</span>"],
    ["yearly plan", "<strong>$49</strong><span>Yearly</span>"],
    ["two prices", "<span>$49</span><span>$39</span>"],
    ["subscription without a period", "<span>$49</span><p>Cancel your subscription any time</p>"],
    ["setup fee", "<span>$49</span><span>$20 setup fee</span>"],
  ] as const;
  it.each(quoteOnly)("refuses %s", (_name, inner) => {
    expect(priceOf(card(inner))?.priceType).toBe("quote_only");
  });

  it("ignores a struck-out price and reads the current one", () => {
    expect(priceOf(card("<del>$50</del><span>$30</span>"))).toMatchObject({ priceType: "fixed", amount: { amount: 3000 } });
  });

  it("joins a separate multiplier, unit, and starting word", () => {
    expect(priceOf(card("<span>Rp 99</span><small>rb</small><small>/bulan</small>"))).toMatchObject({
      priceType: "fixed",
      billingUnit: "per_month",
      amount: { amount: 99_000 },
    });
    expect(priceOf(card("<span>From</span><span>$99</span>"))).toMatchObject({ priceType: "from", minAmount: { amount: 9900 } });
    expect(priceOf(card("<p><sup>$</sup>49</p>"))).toMatchObject({ priceType: "fixed", amount: { amount: 4900 } });
  });

  it("does not turn a wrapper around several cards into an offer", () => {
    const offers = offersOf(`<div class="pricing-cards"><h2>Our plans</h2>
      <div class="pricing-card"><h3>A</h3><b>$5</b></div><div class="pricing-card"><h3>B</h3><b>$9</b></div></div>`);
    expect(offers.map((offer) => offer.title).sort()).toEqual(["A", "B"]);
  });

  it("does not read a programming language as pesos", () => {
    expect(priceOf(card("<span>$49</span><span>PHP 8.2</span>"))).toMatchObject({ priceType: "fixed", amount: { currency: "USD" } });
    expect(offersOf(card("<span>PHP 8.2</span>")).every((offer) => offer.price.priceType === "quote_only")).toBe(true);
  });
});

describe("table headers", () => {
  const table = (headers: string[], cells: string[]) =>
    priceOf(`<table><tr>${headers.map((item) => `<th>${item}</th>`).join("")}</tr>
      <tr>${cells.map((item) => `<td>${item}</td>`).join("")}</tr></table>`);

  it("reads the unit, currency, and tax from the price header", () => {
    expect(table(["Plan", "Price per month"], ["Pro", "$9"])).toMatchObject({ priceType: "fixed", billingUnit: "per_month" });
    expect(table(["Paket", "Harga (Rp)"], ["Pro", "99.000"])).toMatchObject({ amount: { amount: 99_000, currency: "IDR" } });
    expect(table(["Plan", "Price (excl. VAT)"], ["Pro", "$9"])?.tax.treatment).toBe("excluded");
  });

  it("skips a former price", () => {
    expect(table(["Plan", "Old price", "Price"], ["Pro", "$20", "$9"])).toMatchObject({ amount: { amount: 900 } });
  });

  it.each([
    [
      ["Plan", "Price (thousands)"],
      ["Pro", "Rp 99"],
    ],
    [
      ["Paket", "Harga (ribu rupiah)"],
      ["Pro", "Rp 99"],
    ],
    [
      ["Plan", "Price per year"],
      ["Pro", "$99"],
    ],
    [
      ["Room", "Weekday price", "Weekend price"],
      ["Suite", "$90", "$120"],
    ],
    [
      ["Item", "Price", "Unit"],
      ["Rice", "$9", "kg"],
    ],
    [
      ["Plan", "Price from"],
      ["Pro", "$9"],
    ],
  ])("refuses %j", (headers, cells) => {
    expect(table(headers, cells)?.priceType).toBe("quote_only");
  });
});

describe("JSON-LD price rules", () => {
  const jsonLd = (offer: string, url?: string) =>
    offersOf(`<script type="application/ld+json">{"@type":"Product","name":"Pass","offers":{${offer}}}</script>`, url)[0];

  it("reads the original digits of a JSON number", () => {
    expect(jsonLd('"price": 99.000, "priceCurrency": "IDR"')?.price.priceType).toBe("quote_only");
    expect(jsonLd('"price": 19.999, "priceCurrency": "USD"')?.price.priceType).toBe("quote_only");
    expect(jsonLd('"price": 1.500, "priceCurrency": "KWD"')?.price.amount).toEqual({ amount: 1500, currency: "KWD" });
  });

  it("refuses an expired price and never outlives priceValidUntil", () => {
    expect(jsonLd('"price": "10", "priceCurrency": "USD", "priceValidUntil": "2026-12-01"')?.price.priceType).toBe("quote_only");
    const soon = jsonLd('"price": "10", "priceCurrency": "USD", "priceValidUntil": "2026-12-21T06:00:00Z"');
    expect(soon?.validUntil).toBe("2026-12-21T06:00:00.000Z");
  });

  it("refuses unsupported units and quantities", () => {
    for (const spec of [
      '{"unitText":"per year"}',
      '{"unitCode":"ANN"}',
      '{"unitText":"kg"}',
      '{"referenceQuantity":{"value":12,"unitCode":"MON"}}',
    ]) {
      expect(jsonLd(`"price":"10","priceCurrency":"USD","priceSpecification":${spec}`)?.price.priceType).toBe("quote_only");
    }
    expect(jsonLd('"price":"10","priceCurrency":"USD","priceSpecification":{"unitCode":"MON"}')?.price.billingUnit).toBe("per_month");
  });

  it("does not read a bare dollar sign as US dollars on a page from another dollar country", () => {
    const html = card("<span>$49</span>");
    expect(priceOf(html, "https://shop.com.au/pricing")?.priceType).toBe("quote_only");
    expect(priceOf(html.replace("$49", "A$49"), "https://shop.com.au/pricing")?.amount).toEqual({ amount: 4900, currency: "AUD" });
  });
});

describe("offers written at 0.1.0", () => {
  const legacy = (tax: Record<string, unknown>) => {
    const { fees: _fees, ...price } = offersOf(card("<span>$49</span>"))[0]?.price ?? { fees: [] };
    return { ...offersOf(card("<span>$49</span>"))[0], schemaVersion: "0.1.0", price: { ...price, tax } };
  };

  it("still parse and become 0.2.0", () => {
    expect(parseOffer(legacy({ included: true }))).toMatchObject({
      schemaVersion: "0.2.0",
      price: { tax: { treatment: "included" }, fees: [] },
    });
    expect(parseOffer(legacy({ included: false, ratePercent: 11 })).price.tax).toEqual({ treatment: "excluded", ratePercent: 11 });
    expect(parseOffer(legacy({ included: false })).price.tax).toEqual({ treatment: "unknown" });
  });

  it("does not accept the old tax shape at 0.2.0", () => {
    expect(() => parseOffer({ ...legacy({ included: true }), schemaVersion: "0.2.0" })).toThrow();
  });
});
