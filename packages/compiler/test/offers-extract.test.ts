import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { currencyExponent, detectCurrency, extractOffers, type Offer, parseAmountText } from "../src/index.js";

const NOW = "2026-12-21T00:00:00.000Z";
const PAGE_URL = "https://hotel.example/rooms";

function fixture(name: string): string {
  return readFileSync(new URL(`../../../fixtures/offers/${name}`, import.meta.url), "utf8");
}

function byId(offers: Offer[], id: string): Offer {
  const found = offers.find((offer) => offer.id === id);
  if (!found) throw new Error(`offer ${id} is missing`);
  return found;
}

describe("price text parsing", () => {
  it("knows currency exponents", () => {
    expect(currencyExponent("IDR")).toBe(0);
    expect(currencyExponent("USD")).toBe(2);
    expect(currencyExponent("JPY")).toBe(0);
    expect(currencyExponent("KWD")).toBe(3);
    expect(currencyExponent("XXX")).toBe(2);
  });

  it("detects currency codes and symbols", () => {
    expect(detectCurrency("Rp 750.000 per malam")).toBe("IDR");
    expect(detectCurrency("$1,250.00")).toBe("USD");
    expect(detectCurrency("40 EUR")).toBe("EUR");
    expect(detectCurrency("€40")).toBe("EUR");
    expect(detectCurrency("S$20")).toBe("SGD");
    expect(detectCurrency("RM 15")).toBe("MYR");
    expect(detectCurrency("Hubungi kami untuk harga")).toBeUndefined();
  });

  it("parses local number formats", () => {
    expect(parseAmountText("Rp 750.000", 2)).toBe(75_000_000);
    expect(parseAmountText("Rp 1.250.000,50", 2)).toBe(125_000_050);
    expect(parseAmountText("$1,250.00", 2)).toBe(125_000);
    expect(parseAmountText("12,50", 2)).toBe(1250);
    expect(parseAmountText("1.500", 2)).toBe(150_000);
    expect(parseAmountText("1500", 0)).toBe(1500);
  });

  it("rejects ambiguous or empty number text", () => {
    expect(parseAmountText("Call for price", 2)).toBeUndefined();
    expect(parseAmountText("1.2.3", 2)).toBeUndefined();
    expect(parseAmountText("12.34.56", 2)).toBeUndefined();
    expect(parseAmountText("1.500", 3)).toBeUndefined();
    expect(parseAmountText("0.500", 2)).toBeUndefined();
  });

  it("refuses to round digits below the minor unit", () => {
    expect(parseAmountText("12.3456", 2)).toBeUndefined();
    expect(parseAmountText("99,5", 0)).toBeUndefined();
  });
});

describe("JSON-LD offer extraction", () => {
  const html = fixture("jsonld-hotel.html");
  const result = extractOffers(html, PAGE_URL, { now: NOW });

  it("emits one offer per priced item, sorted by confidence then source key", () => {
    expect(result.offers.map((offer) => offer.id)).toEqual(["offer_4006381333931", "offer_hvd_01", "offer_airport_shuttle"]);
    expect(result.offers.every((offer) => offer.source.adapter === "schema_org")).toBe(true);
    expect(result.offers.every((offer) => offer.revision === 1)).toBe(true);
    expect(result.offers.every((offer) => offer.status === "discovered")).toBe(true);
    expect(result.offers.every((offer) => offer.observedAt === NOW)).toBe(true);
    expect(result.offers.every((offer) => offer.validUntil === "2026-12-22T00:00:00.000Z")).toBe(true);
  });

  it("reads a room offer with sku, unit, tax, and availability", () => {
    const room = byId(result.offers, "offer_hvd_01");
    expect(room).toMatchObject({
      kind: "booking",
      title: "Harbor View Double",
      description: "Double bed with a view of the harbor.",
      price: { priceType: "fixed", billingUnit: "per_night", amount: { amount: 12000, currency: "USD" }, tax: { treatment: "included" } },
      availability: { state: "in_stock", checkedAt: NOW },
      source: { adapter: "schema_org", url: PAGE_URL, sourceKey: "HVD-01" },
      confidence: 0.9,
    });
    expect(room.evidence[0]).toMatchObject({
      type: "page",
      url: PAGE_URL,
      locator: "jsonld:HotelRoom/offers[0]",
      observedAt: NOW,
    });
  });

  it("reads an aggregate offer as a range and uses the gtin as source key", () => {
    const suite = byId(result.offers, "offer_4006381333931");
    expect(suite.kind).toBe("product");
    expect(suite.source.sourceKey).toBe("4006381333931");
    expect(suite.price).toEqual({
      priceType: "range",
      billingUnit: "once",
      minAmount: { amount: 18000, currency: "USD" },
      maxAmount: { amount: 22000, currency: "USD" },
      tax: { treatment: "unknown" },
      fees: [],
    });
    expect(suite.evidence[0]?.locator).toBe("jsonld:Product/offers[0]");
  });

  it("marks missing availability as unknown and lowers confidence", () => {
    const shuttle = byId(result.offers, "offer_airport_shuttle");
    expect(shuttle.kind).toBe("service");
    expect(shuttle.price).toMatchObject({ priceType: "fixed", billingUnit: "per_person", amount: { amount: 2500, currency: "USD" } });
    expect(shuttle.availability.state).toBe("unknown");
    expect(shuttle.confidence).toBe(0.8);
    expect(shuttle.source.sourceKey).toBe("Airport shuttle");
    expect(shuttle.evidence[0]?.locator).toBe("jsonld:Service/offers[0]");
  });

  it("honours the offer TTL", () => {
    const short = extractOffers(html, PAGE_URL, { now: NOW, offerTtlSeconds: 3600 });
    expect(short.offers.every((offer) => offer.validUntil === "2026-12-21T01:00:00.000Z")).toBe(true);
  });

  it("caps the number of offers, keeping the highest confidence", () => {
    const capped = extractOffers(html, PAGE_URL, { now: NOW, maxOffers: 1 });
    expect(capped.offers.map((offer) => offer.id)).toEqual(["offer_4006381333931"]);
  });

  it("rejects an invalid timestamp", () => {
    expect(() => extractOffers(html, PAGE_URL, { now: "not-a-date" })).toThrow(/timestamp/i);
  });
});

describe("ambiguous and missing prices", () => {
  const html = fixture("ambiguous-price.html");
  const result = extractOffers(html, "https://pass.example/rates", { now: NOW });

  it("records unpriced items as quote_only with low confidence", () => {
    const weekly = byId(result.offers, "offer_week_1");
    expect(weekly.price).toMatchObject({ priceType: "quote_only", billingUnit: "once", tax: { treatment: "unknown" } });
    expect(weekly.price.amount).toBeUndefined();
    expect(weekly.availability.state).toBe("in_stock");
    expect(weekly.confidence).toBe(0.3);

    const missing = byId(result.offers, "offer_np_1");
    expect(missing.price.priceType).toBe("quote_only");
    expect(missing.confidence).toBe(0.3);
    expect(missing.evidence[0]?.locator).toBe("jsonld:Product");
    expect(missing.availability.state).toBe("unknown");

    const badCurrency = byId(result.offers, "offer_bc_1");
    expect(badCurrency.price.priceType).toBe("quote_only");
    expect(badCurrency.confidence).toBe(0.3);
  });

  it("reads a readable price, a from-price, and stock states", () => {
    const day = byId(result.offers, "offer_day_1");
    expect(day.price).toMatchObject({ priceType: "fixed", amount: { amount: 4000, currency: "EUR" } });
    expect(day.availability.state).toBe("out_of_stock");
    expect(day.confidence).toBe(0.9);

    const group = byId(result.offers, "offer_group_pass");
    expect(group.price).toMatchObject({ priceType: "from", minAmount: { amount: 9000, currency: "EUR" } });
    expect(group.availability.state).toBe("unknown");
    expect(group.confidence).toBe(0.8);
  });

  it("notes every weakened item", () => {
    expect(result.notes.length).toBe(3);
    expect(result.notes.every((note) => note.includes("quote_only"))).toBe(true);
  });
});

describe("pricing table extraction", () => {
  const html = fixture("pricing-table.html");
  const result = extractOffers(html, "https://hotel.example/id/kamar", { now: NOW });

  it("emits one offer per row, sorted by confidence", () => {
    expect(result.offers.map((offer) => offer.id)).toEqual([
      "offer_kamar_deluxe",
      "offer_kamar_standar",
      "offer_ruang_rapat",
      "offer_suite_keluarga",
    ]);
  });

  it("reads Indonesian rupiah prices, units, and stock from a headed table", () => {
    const standard = byId(result.offers, "offer_kamar_standar");
    expect(standard).toMatchObject({
      kind: "booking",
      title: "Kamar Standar",
      price: { priceType: "fixed", billingUnit: "per_night", amount: { amount: 750_000, currency: "IDR" }, tax: { treatment: "unknown" } },
      availability: { state: "in_stock", checkedAt: NOW },
      source: { adapter: "page_table", url: "https://hotel.example/id/kamar", sourceKey: "Kamar Standar" },
      confidence: 0.7,
    });
    expect(standard.evidence[0]?.locator).toBe("table:nth-of-type(1) tr:nth-child(2)");

    const deluxe = byId(result.offers, "offer_kamar_deluxe");
    expect(deluxe.price).toMatchObject({ amount: { amount: 1_250_000, currency: "IDR" } });
    expect(deluxe.availability.state).toBe("out_of_stock");
    expect(deluxe.evidence[0]?.locator).toBe("table:nth-of-type(1) tr:nth-child(3)");
  });

  it("records a row without a price as quote_only", () => {
    const family = byId(result.offers, "offer_suite_keluarga");
    expect(family.price).toMatchObject({ priceType: "quote_only", billingUnit: "once" });
    expect(family.confidence).toBe(0.3);
    expect(family.availability.state).toBe("in_stock");
    expect(family.evidence[0]?.locator).toBe("table:nth-of-type(1) tr:nth-child(4)");
  });

  it("finds the price column in a headerless table", () => {
    const meeting = byId(result.offers, "offer_ruang_rapat");
    expect(meeting.price).toEqual({
      priceType: "from",
      billingUnit: "once",
      minAmount: { amount: 2_500_000, currency: "IDR" },
      tax: { treatment: "unknown" },
      fees: [],
    });
    expect(meeting.availability.state).toBe("unknown");
    expect(meeting.confidence).toBe(0.6);
    expect(meeting.evidence[0]?.locator).toBe("table:nth-of-type(2) tr:nth-child(1)");
  });
});

describe("structured price card extraction", () => {
  const html = fixture("price-cards.html");
  const result = extractOffers(html, "https://acmemail.example/pricing", { now: NOW });

  it("reads package cards with data-package attributes and rupiah prices", () => {
    expect(result.offers.map((offer) => offer.id)).toEqual([
      "offer_grow",
      "offer_scale",
      "offer_start",
      "offer_contact_us_for_custom_pricing",
    ]);
    const start = byId(result.offers, "offer_start");
    expect(start).toMatchObject({
      kind: "product",
      title: "Start",
      price: { priceType: "fixed", billingUnit: "once", amount: { amount: 99_000, currency: "IDR" }, tax: { treatment: "excluded" } },
      availability: { state: "unknown", checkedAt: NOW },
      source: { adapter: "page_table", url: "https://acmemail.example/pricing", sourceKey: "Start" },
      confidence: 0.7,
    });
    expect(start.evidence[0]?.locator).toBe('[data-package="mulai"]');
    expect(byId(result.offers, "offer_grow").price).toMatchObject({ amount: { amount: 349_000, currency: "IDR" } });
    expect(byId(result.offers, "offer_scale").price).toMatchObject({ amount: { amount: 679_000, currency: "IDR" } });
    expect(result.offers.some((offer) => offer.title === "Try")).toBe(false);
    expect(result.offers.some((offer) => offer.title === "Coba")).toBe(false);
  });

  it("records a custom pricing contact link as quote_only without inventing a number", () => {
    const custom = byId(result.offers, "offer_contact_us_for_custom_pricing");
    expect(custom.price).toMatchObject({ priceType: "quote_only", billingUnit: "once" });
    expect(custom.price.amount).toBeUndefined();
    expect(custom.confidence).toBe(0.3);
    expect(custom.description).toContain("100,000 emails");
  });
});

describe("pricing card article extraction", () => {
  const html = fixture("lumewatch-pricing.html");
  const result = extractOffers(html, "https://lumewatch.example/pricing", { now: NOW });

  it("reads monthly USD pricing cards from article.pricing-card markup", () => {
    expect(result.offers.map((offer) => offer.id)).toEqual(["offer_agency", "offer_free", "offer_starter", "offer_team"]);
    expect(byId(result.offers, "offer_starter")).toMatchObject({
      kind: "service",
      title: "Starter",
      price: { priceType: "fixed", billingUnit: "per_month", amount: { amount: 900, currency: "USD" }, tax: { treatment: "unknown" } },
      availability: { state: "unknown", checkedAt: NOW },
      source: { adapter: "page_table", url: "https://lumewatch.example/pricing", sourceKey: "Starter" },
      confidence: 0.7,
    });
    expect(byId(result.offers, "offer_team").price).toMatchObject({ billingUnit: "per_month", amount: { amount: 1900, currency: "USD" } });
    expect(byId(result.offers, "offer_agency").price).toMatchObject({
      billingUnit: "per_month",
      amount: { amount: 4900, currency: "USD" },
    });
    expect(byId(result.offers, "offer_free").price).toMatchObject({ billingUnit: "per_month", amount: { amount: 0, currency: "USD" } });
  });
});

describe("JSON-LD named offers", () => {
  const html = `<script type="application/ld+json">{
    "@type": "WebApplication",
    "name": "Lawdesk",
    "description": "Review work contracts.",
    "offers": [
      {"@type": "Offer", "name": "Pratinjau Gratis", "price": "0", "priceCurrency": "IDR"},
      {"@type": "Offer", "name": "Analisis Lengkap", "price": "19900", "priceCurrency": "IDR", "description": "Sekali bayar"},
      {"@type": "Offer", "name": "Analisis Lengkap+", "price": "39000", "priceCurrency": "IDR", "description": "Sekali bayar"},
      {"@type": "Offer", "name": "Kasus PHK", "price": "99000", "priceCurrency": "IDR", "description": "Sekali bayar"}
    ]
  }</script>`;
  const result = extractOffers(html, "https://lawdesk.example/", { now: NOW });

  it("uses each offer's own name instead of the parent application name", () => {
    expect(result.offers.map((offer) => offer.id)).toEqual([
      "offer_analisis_lengkap",
      "offer_analisis_lengkap_2",
      "offer_kasus_phk",
      "offer_pratinjau_gratis",
    ]);
    expect(result.offers.map((offer) => offer.title).sort()).toEqual([
      "Analisis Lengkap",
      "Analisis Lengkap+",
      "Kasus PHK",
      "Pratinjau Gratis",
    ]);
    expect(byId(result.offers, "offer_kasus_phk").price).toMatchObject({ amount: { amount: 99000, currency: "IDR" } });
  });
});

describe("AcmeMail style pricing table", () => {
  const html = fixture("acmemail.html");
  const result = extractOffers(html, "https://acmemail.example/pricing", { now: NOW });

  it("reads rupiah prices as IDR units with the offer currency exponent", () => {
    const pro = byId(result.offers, "offer_acmemail_pro");
    expect(pro).toMatchObject({
      kind: "product",
      title: "AcmeMail Pro",
      price: { priceType: "fixed", billingUnit: "once", amount: { amount: 99_000, currency: "IDR" }, tax: { treatment: "unknown" } },
      source: { adapter: "page_table", url: "https://acmemail.example/pricing", sourceKey: "AcmeMail Pro" },
    });
    const team = byId(result.offers, "offer_acmemail_team");
    expect(team.price).toMatchObject({ priceType: "fixed", amount: { amount: 349_000, currency: "IDR" } });
  });

  it("turns Talk to us into quote_only without inventing a number", () => {
    const enterprise = byId(result.offers, "offer_acmemail_enterprise");
    expect(enterprise.price).toMatchObject({ priceType: "quote_only", billingUnit: "once" });
    expect(enterprise.price.amount).toBeUndefined();
    expect(enterprise.confidence).toBe(0.3);
    expect(enterprise.availability.state).toBe("in_stock");
  });
});

describe("collisions, duplicates, and limits", () => {
  it("suffixes colliding ids and keeps both offers", () => {
    const html = `<script type="application/ld+json">[
      {"@type":"Product","name":"Day pass","offers":{"@type":"Offer","price":"10","priceCurrency":"USD"}},
      {"@type":"Product","name":"Day pass","offers":{"@type":"Offer","price":"12","priceCurrency":"USD"}}
    ]</script>`;
    const { offers } = extractOffers(html, "https://pass.example/", { now: NOW });
    expect(offers.map((offer) => offer.id)).toEqual(["offer_day_pass", "offer_day_pass_2"]);
    expect(offers.map((offer) => (offer.price.amount?.amount ?? 0) / 100)).toEqual([10, 12]);
  });

  it("drops an exact duplicate that appears in both JSON-LD and a table", () => {
    const html = `<script type="application/ld+json">
      {"@type":"Product","name":"Deluxe Room","offers":{"@type":"Offer","price":"120.00","priceCurrency":"USD"}}
    </script>
    <table><tr><th>Item</th><th>Price</th></tr><tr><td>Deluxe Room</td><td>$120.00</td></tr></table>`;
    const { offers } = extractOffers(html, "https://hotel.example/", { now: NOW });
    expect(offers).toHaveLength(1);
    expect(offers[0]?.source.adapter).toBe("schema_org");
  });

  it("reads a range written in one price string", () => {
    const html = `<script type="application/ld+json">
      {"@type":"Product","name":"Cabana","offers":{"@type":"Offer","price":"100 - 200","priceCurrency":"USD"}}
    </script>`;
    const { offers } = extractOffers(html, "https://beach.example/", { now: NOW });
    expect(offers[0]?.price).toMatchObject({
      priceType: "range",
      minAmount: { amount: 10000, currency: "USD" },
      maxAmount: { amount: 20000, currency: "USD" },
    });
  });

  it("sanitizes ids and truncates long ones to 64 characters", () => {
    const longTitle = `Deluxe Room ${"with a very long description ".repeat(4)}`;
    const html = `<script type="application/ld+json">
      {"@type":"Product","name":"${longTitle}","sku":"Room / Deluxe 2","offers":{"@type":"Offer","price":"10","priceCurrency":"USD"}}
    </script>`;
    const { offers } = extractOffers(html, "https://hotel.example/", { now: NOW });
    expect(offers[0]?.id).toBe("offer_room_deluxe_2");

    const noSku = `<script type="application/ld+json">
      {"@type":"Product","name":"${longTitle}","offers":{"@type":"Offer","price":"10","priceCurrency":"USD"}}
    </script>`;
    const longId = extractOffers(noSku, "https://hotel.example/", { now: NOW }).offers[0]?.id ?? "";
    expect(longId.length).toBeLessThanOrEqual(64);
    expect(longId).toMatch(/^[a-z][a-z0-9_]*$/);
  });

  it("skips a table without a price column and notes it", () => {
    const html = "<table><tr><td>Item</td><td>Quantity</td></tr><tr><td>Chair</td><td>4</td></tr></table>";
    const { offers, notes } = extractOffers(html, "https://shop.example/", { now: NOW });
    expect(offers).toEqual([]);
    expect(notes).toContain("Skipped a table without a price column.");
  });

  it("rejects a page URL that is not a valid URL", () => {
    expect(() => extractOffers("<html></html>", "not a url", { now: NOW })).toThrow(/valid URL/i);
  });
});
