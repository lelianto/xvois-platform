import { describe, expect, it } from "vitest";
import { extractOffers } from "../src/index.js";
import { readPriceText } from "../src/offers/price-text.js";

/** Shapes of real Indonesian websites, written by hand. */
const offersOf = (body: string, path = "/harga", head = "") =>
  extractOffers(`<html lang="id"><head>${head}</head><body>${body}</body></html>`, `https://toko.example${path}`, {
    now: "2026-12-28T08:00:00.000Z",
  }).offers;
const read = (...args: Parameters<typeof offersOf>) =>
  offersOf(...args)
    .map(({ title, price }) => {
      const money = price.amount ?? price.minAmount;
      return price.priceType === "quote_only" ? `${title}: refused` : `${title}: ${price.priceType} ${money?.amount} ${price.billingUnit}`;
    })
    .sort();

describe("short Indonesian amounts", () => {
  it.each([
    ["Rp75rb,-", 75_000],
    ["Rp 2 jt,-", 2_000_000],
  ])("reads %s", (text, amount) => {
    expect(readPriceText(text)).toMatchObject({ priceType: "fixed", amount: { amount, currency: "IDR" } });
  });

  it.each(["$150k", "150k", "10 juta", "Rp150k", "Rp100-200rb", "Rp150kg", "Rp100rb - 200"])("refuses %s", (text) => {
    expect(readPriceText(text).priceType).toBe("quote_only");
  });
});

describe("a switch between paying by year and by month", () => {
  const plans = (unit: string) =>
    ["PRO", "Elite"].map((name, i) => `<li><h3>${name}</h3><p>Rp</p><h4>${i + 6}.900</h4><p>${unit}</p></li>`).join("");
  const page = (around: string, unit = "/bulan/karyawan") => `<div>${around}</div><ul>${plans(unit)}</ul>`;

  it.each([
    "<button>Pertahun</button><span>Hemat 35%</span><button>Perbulan</button>",
    "<button>Per Bulan</button><button>Per Tahun</button>",
    "<button>Per month</button><button>Per year</button><span>Save 20%</span>",
  ])("refuses the monthly price next to %s", (around) => {
    expect(read(page(around))).toEqual(["Elite: refused", "PRO: refused"]);
  });

  it("does not take the units of two prices for a switch", () => {
    const body =
      '<div class="pricing-card"><h3>Bulanan Hemat</h3><p>Rp50.000</p><p>per bulan</p></div>' +
      '<div class="pricing-card"><h3>Setahun</h3><p>Rp500.000</p><p>per tahun</p></div>';
    expect(read(body)).toContain("Bulanan Hemat: fixed 50000 per_month");
  });

  it("reads the same plans without a switch", () => {
    expect(read(page(""))).toEqual(["Elite · per karyawan: fixed 7900 per_month", "PRO · per karyawan: fixed 6900 per_month"]);
  });
});

describe("data that holds the price only as words", () => {
  const service = (name: string, offers: object) =>
    `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", "@type": "Service", name, offers })}</script>`;
  const inWords = (price: string) => ({
    "@type": "Offer",
    priceCurrency: "IDR",
    priceSpecification: { "@type": "PriceSpecification", description: price },
  });
  const box = (name: string, price: string) => `<article><h3>${name}</h3><p>Mulai dari</p><p>${price}</p></article>`;
  const boxes = `<section>${box("Cuci Kasur", "Rp 215.000")}${box("Cuci Sofa", "Rp 70.000/dudukan")}</section>`;

  it("lets the page answer, once for each thing", () => {
    const head = service("Cuci Kasur", inWords("Rp 215.000")) + service("Cuci Sofa", inWords("Rp 70.000/dudukan"));
    // The price of a sofa is for one seat, so it stays without a price.
    expect(read(boxes, "/", head)).toEqual(["Cuci Kasur: from 215000 once", "Cuci Sofa: refused"]);
  });

  it("does not let the page answer what the data left open", () => {
    const head = service("Cuci Kasur", { "@type": "Offer", priceCurrency: "IDR" });
    expect(read(boxes, "/", head)).toEqual(["Cuci Kasur: refused"]);
  });
});
