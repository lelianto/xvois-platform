import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extractOffers, mergeSiteOffers, type PageOffers } from "../src/index.js";

const NOW = "2026-12-21T00:00:00.000Z";
const fixture = (name: string) => readFileSync(new URL(`../../../fixtures/offers/${name}`, import.meta.url), "utf8");
const page = (url: string, html: string): PageOffers => ({ url, ...extractOffers(html, url, { now: NOW }) });
const card = (id: string, title: string, price: string) => `<div data-package="${id}"><h3>${title}</h3><span>${price}</span></div>`;

describe("mergeSiteOffers", () => {
  const english = page("https://acmemail.example/pricing", fixture("price-cards.html"));
  const indonesian = page("https://acmemail.example/id/pricing", fixture("acmemail-id.html"));

  it("keeps one offer per package for the English and Indonesian copies, in any crawl order", () => {
    const expected = ["offer_contact_us_for_custom_pricing", "offer_grow", "offer_scale", "offer_start"];
    for (const pages of [
      [english, indonesian],
      [indonesian, english],
    ]) {
      const offers = mergeSiteOffers(pages);
      expect(offers.map((offer) => offer.id)).toEqual(expected);
      expect(offers.every((offer) => offer.source.url === "https://acmemail.example/pricing")).toBe(true);
    }
  });

  it("pairs translated pages through hreflang when the paths differ", () => {
    const html = `<link rel="alternate" hreflang="id" href="/harga">${card("a", "Start", "Rp 99.000")}`;
    const offers = mergeSiteOffers([
      page("https://shop.example/pricing", html),
      page("https://shop.example/harga", card("x", "Mulai", "Rp 99.000")),
    ]);
    expect(offers.map((offer) => offer.id)).toEqual(["offer_start"]);
  });

  it("merges both languages on one page", () => {
    const offers = mergeSiteOffers([
      page("https://shop.example/", card("start", "Start", "Rp 99.000") + card("start_id", "Mulai saja", "Rp 99.000")),
    ]);
    expect(offers.map((offer) => offer.id)).toEqual(["offer_start"]);
  });

  it("keeps different products that happen to cost the same", () => {
    const offers = mergeSiteOffers([
      page("https://shop.example/tea", card("tea", "Tea", "Rp 99.000")),
      page("https://shop.example/coffee", card("coffee", "Coffee", "Rp 99.000")),
    ]);
    expect(offers.map((offer) => offer.id)).toEqual(["offer_coffee", "offer_tea"]);
  });

  it("keeps a translated price that is in another currency", () => {
    const offers = mergeSiteOffers([
      page("https://shop.example/pricing", card("start", "Start", "$9")),
      page("https://shop.example/id/pricing", card("start", "Mulai", "Rp 99.000")),
    ]);
    expect(offers).toHaveLength(2);
  });

  it("prefers the copy that states the tax and keeps the worst stock state", () => {
    const table = (stock: string) =>
      `<table><tr><th>Plan</th><th>Price</th><th>Stock</th></tr><tr><td>Pro</td><td>$9</td><td>${stock}</td></tr></table>`;
    const [offer, ...others] = mergeSiteOffers([
      page("https://shop.example/", table("Out of stock")),
      page("https://shop.example/pricing", `${table("In stock")}<p>Prices exclude VAT.</p>`),
    ]);
    expect(others).toEqual([]);
    expect(offer).toMatchObject({
      source: { url: "https://shop.example/pricing" },
      price: { tax: { treatment: "excluded" } },
      availability: { state: "out_of_stock" },
    });
  });
});
