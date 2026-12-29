import { describe, expect, it } from "vitest";
import { extractOffers } from "../src/index.js";

const read = (body: string) =>
  extractOffers(`<html><head><title>Shop</title></head><body>${body}</body></html>`, "https://shop.example/pricing", {
    now: "2026-12-24T08:00:00.000Z",
  }).offers.map(({ title, price }) => [title, price.priceType, price.amount?.amount, price.amount?.currency, price.billingUnit]);
const box = (title: string, price: string, more = "", tag = "h2") =>
  `<div class="col"><div class="x"><${tag}>${title}</${tag}><div>${price}</div><ul>${more}</ul><a href="#">Sign up</a></div></div>`;

describe("price boxes without a known class name", () => {
  it("reads boxes next to each other that have a title and a price", () => {
    expect(
      read(
        `<h1>Pricing</h1><div class="row">${box("Hobbyist", "$0 <span>/ month</span>", "<li>20 jobs</li>")}${box("Business", "$20 <span>/ month</span>", "<li>100 jobs</li>")}</div>`,
      ),
    ).toEqual([
      ["Business", "fixed", 2_000, "USD", "per_month"],
      ["Hobbyist", "fixed", 0, "USD", "per_month"],
    ]);
  });

  it("reads products of a shop, in rupiah and with small headings", () => {
    const list = `<ul><li>${box("Kopi Gayo", "Rp 85.000", "", "h3")}</li><li>${box("Kopi Toraja", "Rp 92.000", "", "h3")}</li></ul>`;
    expect(read(`<h2>Produk</h2>${list}`)).toEqual([
      ["Kopi Gayo", "fixed", 85_000, "IDR", "once"],
      ["Kopi Toraja", "fixed", 92_000, "IDR", "once"],
    ]);
  });

  it("takes the heading as the title, not a label above it, and allows headings inside a box", () => {
    const inner = (title: string, price: string, label = "") =>
      `<section>${label}<h3>${title}</h3><p>${price}</p><p>per month</p><h4>What you get</h4><p>Support</p></section>`;
    expect(read(`<div>${inner("Basic", "€9")}${inner("Plus", "€19", "<span>Most popular</span>")}</div>`)).toEqual([
      ["Basic", "fixed", 900, "EUR", "per_month"],
      ["Plus", "fixed", 1_900, "EUR", "per_month"],
    ]);
  });

  const two = (title: string, a: string, b: string, period: string) =>
    box(title, `<span>${a}</span><span>/month</span><span>${b}</span><span>/${period}</span>`);

  it("reads the monthly price next to a yearly one", () => {
    expect(read(`<div>${two("Basic", "$9", "$90", "year")}${two("Plus", "$19", "$190", "year")}</div>`)).toEqual([
      ["Basic", "fixed", 900, "USD", "per_month"],
      ["Plus", "fixed", 1_900, "USD", "per_month"],
    ]);
  });

  it("does not guess between two monthly prices in one box", () => {
    const found = read(`<div>${two("Basic", "$9", "$7", "month")}${two("Plus", "$19", "$15", "month")}</div>`);
    expect(found.map(([, type]) => type)).toEqual(["quote_only", "quote_only"]);
  });

  it("does not answer what the data of the page left open", () => {
    const data = `<script type="application/ld+json">{"@type":"Product","name":"Basic","offers":{"@type":"Offer","price":"soon"}}</script>`;
    expect(read(`${data}<div>${box("Basic", "$9")}${box("Plus", "$19")}</div>`).filter(([, type]) => type === "fixed")).toEqual([]);
  });

  it.each([
    ["one box alone", `<div>${box("Our story", "$20")}</div>`],
    [
      "articles that mention money",
      `<div>${box("How we grew", "We started with $500 and a borrowed laptop in a small garage.")}${box("What we learned", "It cost us $90 a month to find out that nobody read our mail.")}</div>`,
    ],
    ["boxes without a price", `<div>${box("Fast", "Ten times faster")}${box("Safe", "99.9 percent")}</div>`],
    ["a menu", `<nav>${box("Basic", "$9")}${box("Plus", "$19")}</nav>`],
    ["hidden boxes", `<div hidden>${box("Basic", "$9")}${box("Plus", "$19")}</div>`],
  ])("finds nothing in %s", (_name, body) => {
    expect(read(body)).toEqual([]);
  });

  it("stays out of the way when the page has cards or data that say it better", () => {
    const card = `<div class="pricing-card"><h3>Pro</h3><p>$30</p><p>per month</p></div>`;
    expect(read(`${card}<div>${box("Old offer", "$9")}${box("Older offer", "$19")}</div>`).map(([title]) => title)).toEqual(["Pro"]);
  });

  it("keeps the monthly plan price distinct from labels and extra usage rates", () => {
    const plan = (title: string, price: string, overage: string, badge = "") =>
      `<article class="pricing-card">${badge}<h3>${title}</h3><p>${price}</p><p>${overage}</p><h4>Includes</h4></article>`;
    const cards = [
      plan("Free", "$0.00/mo", "Extra usage unavailable"),
      plan("Basic", "$<span>15.00</span>/mo", "Extra emails @ $<span>1.80</span> / 1,000"),
      plan("Pro", "$16.50/mo", "Extra emails @ $1.30 / 1,000", "<span>Most Popular!</span>"),
      plan("Platform", "$18.00/mo", "Extra emails @ $1.20 / 1,000"),
    ].join("");
    expect(read(`<section class="pricing-cards-section"><div><div class="pricing-cards">${cards}</div></div></section>`)).toEqual([
      ["Basic", "fixed", 1500, "USD", "per_month"],
      ["Free", "fixed", 0, "USD", "per_month"],
      ["Platform", "fixed", 1800, "USD", "per_month"],
      ["Pro", "fixed", 1650, "USD", "per_month"],
    ]);
  });

  it("cannot use a usage rate as a standalone monthly price", () => {
    expect(read('<article class="pricing-card"><h3>Usage</h3><p>Extra calls @ $3 / 1,000</p></article>')).toEqual([
      ["Usage", "quote_only", undefined, undefined, "once"],
    ]);
  });

  it("prefers the starting price from the comparison header over a fixed-looking summary", () => {
    const summary = '<article class="pricing-card"><h3>Growth</h3><p>$49/mo</p></article>';
    const comparison = `<table><thead><tr><th>Features</th><th><span>Free</span><span>$0/mo</span></th>
      <th><span>Growth</span><span>From $49/mo</span></th></tr></thead><tbody><tr><th>Contacts</th><td>100</td><td>5,000</td></tr></tbody></table>`;
    expect(read(summary + comparison)).toEqual([
      ["Free", "fixed", 0, "USD", "per_month"],
      ["Growth", "from", undefined, undefined, "per_month"],
    ]);
  });

  it("uses the named plan and keeps the quantity as part of its price tier", () => {
    const table = (title: string, amount: number) => `<section><h2>${title} Pricing Tiers</h2><div><table>
      <tr><th>Subscribers</th><th>Email Sends</th><th>Monthly Cost</th><th>Annually Cost</th></tr>
      <tr><td>1,000</td><td>10,000</td><td>$${amount}</td><td>$${amount * 10}</td></tr></table></div></section>`;
    expect(read(table("Lite", 25) + table("Plus", 45))).toEqual([
      ["Lite · 1,000 subscribers", "fixed", 2500, "USD", "per_month"],
      ["Plus · 1,000 subscribers", "fixed", 4500, "USD", "per_month"],
    ]);
  });

  it("does not advertise anonymous quantity rows or calls to action as plans", () => {
    expect(
      read(`<table><tr><th>Subscribers</th><th>Monthly Cost</th></tr><tr><td>500</td><td>$10</td></tr></table>
      <div class="pricing-card"><button>Buy Now</button><p>Contact limit exceeded</p></div>`),
    ).toEqual([]);
  });

  it("reads plan cards with badges and refuses trials or annual totals that the model cannot represent", () => {
    const plan = (name: string, price: string, condition = "") =>
      `<div class="pricing__plan-card"><div class="pricing__plan-badge">${name}</div><p>${price}</p>${condition}<p>10,000 emails/month</p></div>`;
    expect(
      read(
        [
          plan("Free", "$0/month"),
          plan(
            "Basic",
            "<span>Starting at</span><span>$</span><span>15</span><span>/mo</span>",
            "<p>Extra usage</p><p><span>from</span><span>$</span><span>1.80</span><span>/ 1,000 emails</span></p>",
          ),
          plan("Annual", "$8.10/month", "<p>Billed annually</p>"),
          plan("Foundation", "<span>Free for 1 month, then</span><span>$</span><span>35</span><span>/mo</span>"),
        ].join(""),
      ),
    ).toEqual([
      ["Free", "fixed", 0, "USD", "per_month"],
      ["Basic", "from", undefined, undefined, "per_month"],
      ["Annual", "quote_only", undefined, undefined, "once"],
      ["Foundation", "quote_only", undefined, undefined, "once"],
    ]);
  });
});
