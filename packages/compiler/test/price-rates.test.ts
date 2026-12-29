import { describe, expect, it } from "vitest";
import { extractOffers, readPriceRates, readRateText } from "../src/index.js";

/** Prices for each piece or year. Shapes of real websites, written by hand. */
const htmlOf = (body: string, head = "") => `<html lang="id"><head>${head}</head><body>${body}</body></html>`;
const urlOf = (path: string) => `https://toko.example${path}`;
const NOW = "2026-12-28T08:00:00.000Z";
const rates = (body: string, { path = "/harga", head = "" } = {}) =>
  readPriceRates(htmlOf(body, head), urlOf(path), NOW).map(({ title, price, per }) => {
    const money = price.amount ?? price.minAmount;
    return `${title}: ${price.priceType} ${money?.currency} ${money?.amount} per ${per.join(" per ")}`;
  });

describe("the text of a price for each piece or year", () => {
  it.each([
    ["Rp 70.000/dudukan", 70_000, ["dudukan"]],
    ["Rp 40.000/m²", 40_000, ["m²"]],
    ["Rp 100.000/50m²", 100_000, ["50 m²"]],
    ["Rp 99.000 / kg", 99_000, ["kg"]],
    ["Rp4jt/tahun", 4_000_000, ["year"]],
    ["Rp 500.000 per tahun", 500_000, ["year"]],
    ["Rp 500.000 tahunan", 500_000, ["year"]],
    ["Rp 25rb/orang/hari", 25_000, ["person", "day"]],
    ["$120 per year", 12_000, ["year"]],
    ["€90 / user / year", 9_000, ["user", "year"]],
  ])("reads %s", (text, amount, per) => {
    expect(readRateText(text)).toMatchObject({ price: { priceType: "fixed", amount: { amount } }, per });
  });

  it("keeps the words that make it the lowest price, and the tax", () => {
    expect(readRateText("Mulai dari Rp 70.000/dudukan")).toMatchObject({ price: { priceType: "from", minAmount: { amount: 70_000 } } });
    expect(readRateText("Rp 4jt/tahun + PPN 11%")).toMatchObject({
      price: { tax: { treatment: "excluded", ratePercent: 11 } },
      per: ["year"],
    });
  });

  it.each([
    // The reader of offers knows these already.
    "Rp 50.000/bulan",
    "Rp 50.000/pcs",
    "Rp 50.000",
    // A price per month that depends on something else stays refused.
    "$8/month billed annually",
    "$8/user/month",
    // Only for a while, or for a number of things that is not a measure.
    "Rp 500.000/tahun pertama",
    "$99/first year",
    "$0.90/1,000 emails",
    "Rp 99.000/3 tahun",
    // Not clear.
    "Rp 99k/kg",
    "99.000/kg",
    "Rp 70.000 - 90.000 per dudukan mobil besar sekali",
    "Hemat Rp 20.000/kg",
    "Rp 20.000/kg*",
    "Rp 70.000/",
    "Rp 70.000/diskon",
  ])("refuses %s", (text) => {
    expect(readRateText(text)).toBeUndefined();
  });
});

describe("the prices for each piece or year on a page", () => {
  const box = (name: string, ...lines: string[]) => `<article><h3>${name}</h3>${lines.map((line) => `<p>${line}</p>`).join("")}</article>`;

  it("reads services that are priced by the piece", () => {
    const body = `<section>${box("Cuci Sofa", "Mulai dari", "Rp 70.000/dudukan")}${box("Cuci Karpet", "Rp 40.000/m²")}</section>`;
    expect(rates(body, { path: "/" })).toEqual(["Cuci Sofa: from IDR 70000 per dudukan", "Cuci Karpet: fixed IDR 40000 per m²"]);
  });

  it("reads plans that are paid by the year, next to what that is for each month", () => {
    const plan = (name: string, year: string, month: string) =>
      box(name, "Untuk tim hingga 25 user", `<b>${year}</b><span>/tahun</span>`, `Setara ${month}/bulan`, "Coba Gratis 14 Hari");
    const body = `<section>${plan("Core", "Rp4jt", "Rp333rb")}${plan("Priority", "Rp6jt", "Rp500rb")}</section>`;
    expect(rates(body, { path: "/" })).toEqual(["Core: fixed IDR 4000000 per year", "Priority: fixed IDR 6000000 per year"]);
  });

  it("never turns them into an offer that an owner could approve or sell", () => {
    const body = `<section>${box("Cuci Sofa", "Rp 70.000/dudukan")}${box("Core", "Rp4jt/tahun")}</section>`;
    const { offers } = extractOffers(htmlOf(body), urlOf("/harga"), { now: NOW });
    expect(offers.filter(({ price }) => price.priceType !== "quote_only")).toEqual([]);
  });

  it.each([
    ["two prices", ["Rp 70.000/dudukan", "Rp 90.000/dudukan"]],
    ["a price beside it", ["Rp 70.000/dudukan", "Rp 50.000"]],
    ["only the first year", ["Rp 500.000/tahun", "untuk tahun pertama"]],
    ["what is saved", ["Hemat", "Rp 20.000/kg"]],
    ["what comes on top", ["Tambahan user", "Rp 20.000/user/tahun"]],
  ])("leaves out a box with %s", (_name, lines) => {
    expect(rates(`<section>${box("Satu", ...lines)}${box("Dua", ...lines)}</section>`)).toEqual([]);
  });

  it("reads the rows of a table, and says which column has the lowest price", () => {
    const table = (head: string, ...rows: string[][]) =>
      `<table><tr>${head
        .split("|")
        .map((cell) => `<th>${cell}</th>`)
        .join("")}</tr>${rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`).join("")}</table>`;
    expect(rates(table("Layanan|Harga", ["Cuci kering", "Rp 7.000/kg"], ["Setrika", "Rp 5.000/kg"]))).toEqual([
      "Cuci kering: fixed IDR 7000 per kg",
      "Setrika: fixed IDR 5000 per kg",
    ]);
    expect(rates(table("Layanan|Mulai dari", ["Cuci kering", "Rp 7.000/kg"]))).toEqual(["Cuci kering: from IDR 7000 per kg"]);
    // Which of the two columns counts depends on the buyer.
    expect(rates(table("Layanan|Biasa|Kilat", ["Cuci kering", "Rp 7.000/kg", "Rp 12.000/kg"]))).toEqual([]);
    expect(rates(table("Bulan|Pendapatan", ["Toko A", "Rp 7.000/kg"]))).toEqual([]);
  });

  const data = (value: object) =>
    `<script type="application/ld+json">${JSON.stringify({ "@context": "https://schema.org", ...value })}</script>`;

  it("reads the data of the page, and prefers what visitors see", () => {
    const sofa = (name: string) =>
      data({ "@type": "Service", name, offers: { "@type": "Offer", priceSpecification: { description: "Rp 70.000/dudukan" } } });
    const plan = data({
      "@type": "Product",
      name: "Pro",
      offers: { "@type": "Offer", priceSpecification: { price: "120.00", priceCurrency: "USD", unitText: "year" } },
    });
    expect(rates("<p>Halo</p>", { head: sofa("Cuci Sofa") + plan })).toEqual([
      "Cuci Sofa: fixed IDR 70000 per dudukan",
      "Pro: fixed USD 12000 per year",
    ]);
    const body = `<section>${box("Cuci Sofa", "Mulai dari", "Rp 70.000/dudukan")}${box("Cuci Karpet", "Rp 40.000/m²")}</section>`;
    expect(rates(body, { head: sofa("Cuci Sofa") })[0]).toBe("Cuci Sofa: from IDR 70000 per dudukan");
  });

  it("takes the unit of a number in the data from the page, when the page is clear about it", () => {
    const core = { "@type": "Offer", name: "Core", price: "4000000", priceCurrency: "IDR" };
    const head = data({ "@type": "SoftwareApplication", name: "Kolab", offers: [core] });
    const shown = "<div><p>Core</p><span>Rp4jt</span><span>/tahun</span><p>Setara Rp333rb/bulan</p></div>";
    expect(rates(shown, { path: "/", head })).toEqual(["Core: fixed IDR 4000000 per year"]);
    expect(rates(`${shown}<p>Rp4jt</p>`, { path: "/", head })).toEqual([]);
    expect(rates(`${shown}<p>Rp4jt/cabang</p>`, { path: "/", head })).toEqual([]);
  });

  it("leaves out data that is out of date, and prices of others", () => {
    const price = { price: "120.00", priceCurrency: "USD", priceSpecification: { unitCode: "ANN" } };
    const old = { "@type": "Offer", ...price, priceValidUntil: "2026-01-31" };
    expect(rates("", { head: data({ "@type": "Product", name: "Pro", offers: old }) })).toEqual([]);
    const body = `<section>${box("Kami", "Rp 70.000/kg")}${box("Mereka", "Rp 90.000/kg")}</section>`;
    expect(rates(body, { path: "/perbandingan" })).toEqual([]);
  });
});
