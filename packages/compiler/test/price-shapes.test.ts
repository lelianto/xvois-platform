import { describe, expect, it } from "vitest";
import { extractOffers, mergeSiteOffers } from "../src/index.js";

/** Shapes of real price pages, written by hand. What the page leaves open stays without a price. */
const offersOf = (body: string, path = "/pricing") =>
  extractOffers(`<html><head><title>Shop</title></head><body>${body}</body></html>`, `https://shop.example${path}`, {
    now: "2026-12-24T08:00:00.000Z",
  }).offers;
const read = (body: string, path?: string) =>
  offersOf(body, path)
    .map(({ title, price }) => {
      const money = price.amount ?? price.minAmount;
      return price.priceType === "quote_only"
        ? `${title}: refused`
        : `${title}: ${price.priceType} ${money?.currency} ${money?.amount} ${price.billingUnit}`;
    })
    .sort();
const priced = (body: string, path?: string) => read(body, path).filter((line) => !line.endsWith("refused"));
const card = (title: string, price: string) => `<div class="pricing-card"><h3>${title}</h3>${price}</div>`;

describe("Indonesian price forms", () => {
  it.each([
    ["Rp299ribu/bulan/outlet", "Basic · per outlet: fixed IDR 299000 per_month"],
    ["Rp299.000 per outlet/bulan", "Basic · per outlet: fixed IDR 299000 per_month"],
    ["Rp 45rb per pengguna per bulan", "Basic · per pengguna: fixed IDR 45000 per_month"],
    ["Rp 299 rb / bulan", "Basic: fixed IDR 299000 per_month"],
    ["Rp1,5 juta/bulan", "Basic: fixed IDR 1500000 per_month"],
    ["Rp 15.000,-/bln", "Basic: fixed IDR 15000 per_month"],
    ["Mulai dari Rp299ribu/bulan", "Basic: from IDR 299000 per_month"],
    ["Mulai Rp299ribu/bulan/outlet", "Basic: refused"],
    ["Rp299ribu/tahun/outlet", "Basic: refused"],
  ])("reads %s", (price, expected) => {
    expect(read(card("Basic", `<p>${price}</p>`))).toEqual([expected]);
  });

  it("reads a sign and a code for the same currency", () => {
    expect(read(card("Scale", "<p>$149USD / mo</p>"))).toEqual(["Scale: fixed USD 14900 per_month"]);
    expect(read(card("Scale", "<p>$149 USD</p><p>per month</p>"))).toEqual(["Scale: fixed USD 14900 per_month"]);
    expect(read(card("Scale", "<p>$149AUD / mo</p>"))).not.toEqual(["Scale: fixed USD 14900 per_month"]);
  });

  it("reads a currency, a number and a unit that stand apart", () => {
    expect(read(card("Starter", "<h4><span>Rp</span> 249.000</h4><span>per outlet/bulan</span>"))).toEqual([
      "Starter · per outlet: fixed IDR 249000 per_month",
    ]);
  });
});

describe("a footnote on a price", () => {
  const plan = "<div>Rp399.000 <small>/bulan*</small></div>";

  it("refuses the price when the note says that a year is paid", () => {
    const offers = offersOf(`${card("Essentials", plan)}<p>*harga khusus kontrak pertama, dibayar per tahun</p>`);
    expect(offers.map(({ price, terms }) => [price.priceType, terms.notes?.[0]])).toEqual([
      ["quote_only", "the price is for a year in advance"],
    ]);
  });

  it("never falls back to the former price next to it", () => {
    const discounted = "<span>Rp399.000</span><span>Diskon 25%</span><div>Rp299.250 <small>/bulan*</small></div>";
    expect(priced(`${card("Essentials", discounted)}<p>*harga khusus kontrak pertama, dibayar per tahun</p>`)).toEqual([]);
  });

  it("is seen when a list of features follows the price", () => {
    const discounted =
      "<span>Rp899.000</span><span>Diskon 25%</span><div>Rp674.250 <small>/bulan*</small></div><ul><li>Termasuk semua fitur di Essentials</li></ul>";
    expect(priced(`${card("Plus", discounted)}<p>*harga khusus kontrak pertama, dibayar per tahun</p>`)).toEqual([]);
  });

  it.each(["", "<p>*Hanya untuk pelanggan baru</p>"])("refuses the price when the note is missing or sets a condition: %s", (note) => {
    expect(priced(card("Essentials", plan) + note)).toEqual([]);
  });

  it("reads the price when the note is only about tax", () => {
    const [offer] = offersOf(`${card("Essentials", plan)}<p>* Harga belum termasuk PPN</p>`);
    expect(offer?.price).toMatchObject({ amount: { amount: 399_000 }, billingUnit: "per_month", tax: { treatment: "excluded" } });
  });
});

describe("a former price with a discount", () => {
  const sale = (label: string, after = "") => `<i>Rp 25.000</i><i>${label}</i><b>Rp</b><b>15.000</b><i>/bln</i>${after}`;

  it("reads the price that is paid now", () => {
    expect(read(card("Entry", sale("Diskon 40%")))).toEqual(["Entry: fixed IDR 15000 per_month"]);
  });

  it.each([
    ["the percentage does not fit", sale("Diskon 10%")],
    ["it ends after some months", sale("Diskon 40%", "<p>untuk 3 bulan pertama</p>")],
    ["it renews at another price", sale("Diskon 40%", "<p>Renews at the normal price</p>")],
  ])("is refused when %s", (_name, body) => {
    expect(priced(card("Entry", body))).toEqual([]);
  });

  it("gives the period to the same price in the data of the page", () => {
    const data = `<script type="application/ld+json">${JSON.stringify({
      "@type": "Product",
      name: "Hosting Entry",
      offers: { "@type": "Offer", price: "15000", priceCurrency: "IDR" },
    })}</script>`;
    const box = (name: string, body: string) => `<div><h3>${name}</h3>${body}</div>`;
    expect(read(data + box("Entry", sale("Diskon 40%")))).toEqual(["Hosting Entry: fixed IDR 15000 per_month"]);
    const gift = "<p>Free domain, dan plugin premium senilai Rp 10 juta.</p>";
    expect(read(data + box("Entry", gift + sale("Diskon 40%")))).toEqual(["Hosting Entry: fixed IDR 15000 per_month"]);
    // Under another name the same amount per month proves nothing, but then "once" is not sure either.
    expect(read(data + box("Backup", sale("Diskon 40%")))).toEqual(["Hosting Entry: refused"]);
    expect(read(data + box("Backup", "<p>Rp 99.000 /bln</p>"))).toEqual(["Hosting Entry: refused"]);
  });
});

describe("a condition on a monthly price", () => {
  it.each(["<p>for the first 3 months</p>", "<p>untuk 3 bulan pertama</p>", "<p>First year</p>"])(
    "refuses a price that ends: %s",
    (note) => {
      expect(priced(card("Basic", `<b>$5</b><i>per month</i>${note}`))).toEqual([]);
    },
  );

  it("keeps the price when only an extra is for the first year", () => {
    expect(read(card("Basic", "<b>$5</b><i>per month</i><p>Free domain for the first year</p>"))).toEqual([
      "Basic: fixed USD 500 per_month",
    ]);
  });

  it.each(["Semua harga dibayar per tahun.", "All prices are billed annually."])("refuses every price when the page says: %s", (note) => {
    expect(priced(`<p>${note}</p>${card("Basic", "<b>$5</b><i>per month</i>")}`)).toEqual([]);
  });
});

describe("a range in the data of the page without a period", () => {
  const data = `<script type="application/ld+json">${JSON.stringify({
    "@type": "Product",
    name: "Cloud Hosting",
    offers: { "@type": "AggregateOffer", lowPrice: "120000", highPrice: "470000", priceCurrency: "IDR" },
  })}</script>`;

  it.each([
    ["is per month when the page shows both ends per month", "<p>Rp 120.000 /bln</p><p>Rp 470.000 /bln</p>", "range IDR 120000 per_month"],
    ["is refused when only one end is shown per month", "<p>Rp 120.000 /bln</p>", "refused"],
    ["is refused when a year may be paid", "<p>Rp 120.000 /bln</p><p>Rp 470.000 /bln</p><b>Bulanan</b><b>Tahunan</b>", "refused"],
    ["is refused when the page shows no month, because hosting is paid again and again", "<p>Rp 120.000</p><p>Rp 470.000</p>", "refused"],
  ])("%s", (_name, body, expected) => {
    expect(read(data + body)).toEqual([`Cloud Hosting: ${expected}`]);
  });
});

describe("a monthly price between prices for longer terms", () => {
  const term = (month: string, total: string, months: number) =>
    `<p>US$${month}</p><p>per month</p><p>US$${total} for ${months} months</p>`;
  const plan = (name: string, month: string, ...terms: string[]) =>
    `<div><h2>${name}</h2><p>US$${month}</p><p>per month</p><p>Pay yearly and save US$12</p>${terms.join("")}</div>`;

  it("is the one without a total for several months", () => {
    const solo = plan("Solo", "6", term("5", "60", 12), term("4.67", "168", 36));
    const duo = plan("Duo", "10", term("8", "96", 12), term("7.47", "268.80", 36));
    expect(read(`<div>${solo}${duo}</div>`)).toEqual(["Duo: fixed USD 1000 per_month", "Solo: fixed USD 600 per_month"]);
  });

  it.each([
    ["a total does not fit its month", term("5", "70", 12)],
    ["the longer term costs more", term("9", "108", 12)],
    ["two prices have no total", `<p>US$5</p><p>per month</p>${term("4", "48", 12)}`],
  ])("is refused when %s", (_name, terms) => {
    expect(priced(`<div>${plan("Solo", "6", terms)}${plan("Duo", "6", terms)}</div>`)).toEqual([]);
  });

  it("is refused when every price has a total", () => {
    const only = (name: string) => `<div><h2>${name}</h2>${term("5", "60", 12)}</div>`;
    expect(priced(`<div>${only("Solo")}${only("Duo")}</div>`)).toEqual([]);
  });
});

describe("a monthly price named inside the terms for a year", () => {
  const plan = (name: string, price: string, terms: string) =>
    `<div><h2>${name}</h2><span>$</span><div>${price}</div><span>USD</span><p>${terms}</p></div>`;

  it("is read, with what it is for", () => {
    const standard = plan("Standard", "5", "Per user/month if billed annually ($6 billed monthly)");
    const premium = plan("Premium", "10", "Per user/month if billed annually ($12.50 billed monthly)");
    expect(read(`<div>${standard}${premium}</div>`)).toEqual([
      "Premium · per user: fixed USD 1250 per_month",
      "Standard · per user: fixed USD 600 per_month",
    ]);
  });

  it("is read from the data of the page", () => {
    const offer = (price: number, billingDuration: string) => ({
      "@type": "Offer",
      name: "Standard",
      priceSpecification: {
        "@type": "UnitPriceSpecification",
        price,
        priceCurrency: "USD",
        billingDuration,
        description: "Per user/month if billed annually ($6 billed monthly)",
      },
    });
    const page = (...offers: unknown[]) =>
      `<script type="application/ld+json">${JSON.stringify({ "@type": "SoftwareApplication", name: "Boards", offers })}</script>`;
    expect(priced(page(offer(6, "P1M"), offer(60, "P1Y")))).toEqual(["Standard · per user: fixed USD 600 per_month"]);
    // The price for who pays a year in advance is not the monthly price, whatever the data calls it.
    expect(priced(page(offer(5, "P1M")))).toEqual([]);
  });

  it.each([
    "Per user/month if billed annually",
    "Per user/month if billed annually ($4 billed monthly)",
    "Per user if billed annually ($6 billed monthly)",
  ])("is refused with %s", (terms) => {
    expect(priced(`<div>${plan("Standard", "5", terms)}${plan("Premium", "10", terms)}</div>`)).toEqual([]);
  });
});

describe("credits inside a plan", () => {
  const plan = (name: string, price: string, credits: string) =>
    `<li><h3>${name}</h3><span>$</span>${price}<span>Per month, per workspace</span><p>${credits}</p></li>`;
  const data = (low: string, high: string) =>
    `<script type="application/ld+json">${JSON.stringify({
      "@type": "WebApplication",
      name: "Chat",
      offers: { "@type": "AggregateOffer", lowPrice: low, highPrice: high, priceCurrency: "USD" },
    })}</script>`;
  const plans = `<ul>${plan("Mini", "45", "$ 5 included AI credits")}${plan("Plus", "295", "$ 75 included AI credits")}</ul>`;

  it("are not a second price", () => {
    expect(read(plans)).toEqual(["Mini · per workspace: fixed USD 4500 per_month", "Plus · per workspace: fixed USD 29500 per_month"]);
  });

  it("are read next to data that only gives a range around the prices", () => {
    expect(priced(data("0", "295") + plans)).toEqual([
      "Mini · per workspace: fixed USD 4500 per_month",
      "Plus · per workspace: fixed USD 29500 per_month",
    ]);
  });

  it("leave no trace of other boxes that show no clear price", () => {
    const compare = `<ul>${plan("Mini", "45", "$ 5 extra")}${plan("Plus", "295", "$ 75 extra")}</ul>`;
    expect(read(data("0", "295") + compare)).toEqual(["Chat: refused"]);
  });

  it("are left alone when the range of the data does not hold every price", () => {
    expect(priced(data("0", "100") + plans)).toEqual([]);
  });
});

describe("a name and a price in one table cell", () => {
  const row = (name: string, price: string) =>
    `<tr><th scope="row"><span>${name}</span><small>${price}</small></th><td>3 projects</td><td>Everything you need</td></tr>`;

  it("reads both, and refuses a price for a year", () => {
    const rows = row("Freelancer", "$29<span>/mo</span>") + row("Unlimited", "$199<span>/mo, billed annually</span>");
    expect(read(`<table><tbody>${rows}</tbody></table>`)).toEqual(["Freelancer: fixed USD 2900 per_month", "Unlimited: refused"]);
  });
});

describe("price boxes without a heading", () => {
  const box = (name: string, price: string, unit: string, label = "") =>
    `<div><div>${label}<div><p>${name}</p></div><p>${price}</p><p>${unit}</p></div><div><b>Paket yang mendukung operasi dasar usaha Anda setiap hari</b><a href="#">Jadwalkan Demo</a></div></div>`;
  const plans = `<div>${box("Basic", "Rp299.000", "Per outlet/bulan")}${box("Pro", "Rp499.000", "Per outlet/bulan", "<p>Populer</p>")}</div>`;

  it("are read on a page about prices", () => {
    expect(read(`<h1>Harga Aplikasi Kasir</h1>${plans}`, "/harga")).toEqual([
      "Basic · per outlet: fixed IDR 299000 per_month",
      "Pro · per outlet: fixed IDR 499000 per_month",
    ]);
  });

  it("are named by their limit when they have no other name", () => {
    const tier = (price: string, limit: string, hidden = "") =>
      `<button${hidden}><span data-price>${price}</span><span>${limit}</span></button>`;
    const tiers = [
      tier("$15/month", "Up to 100,000 monthly pageviews"),
      tier("$25/month", "Up to 200,000 monthly pageviews"),
      tier("$60/month", "Up to 1,000,000 monthly pageviews", ' aria-hidden="true"'),
      tier("Custom", "Over 25,000,000 monthly pageviews"),
    ];
    expect(read(`<div>${tiers.join("")}</div>`)).toEqual([
      "Up to 100,000 monthly pageviews: fixed USD 1500 per_month",
      "Up to 200,000 monthly pageviews: fixed USD 2500 per_month",
    ]);
  });

  it("keep a price for the smallest quantity as a starting price", () => {
    const dev =
      "<div><span>Untuk developer</span><div>Paket Dev</div><div>Pay-per-send</div><p>Rp 300.000</p><div>untuk 25.000 Email Credits · berlaku 1 tahun</div></div>";
    const marketing =
      "<div><div>Paket Marketing</div><div>Unlimited sending</div><p><span>Rp 138.600</span><span>/bulan</span></p><div>mulai dari 1.000 kontak · unlimited</div></div>";
    expect(read(`<div>${dev}${marketing}</div>`)).toEqual([
      "Paket Dev: fixed IDR 300000 once",
      "Paket Marketing: from IDR 138600 per_month",
    ]);
  });

  it.each([
    ["another kind of page", plans, "/solusi/toko"],
    ["one box alone", `<div>${box("Basic", "Rp299.000", "Per bulan")}</div>`, "/harga"],
    [
      "a picture of the product",
      "<div><div><span>Iuran kebersihan</span><span>Rp15.000</span></div><div><span>Belanja</span><span>Rp68.000</span></div></div>",
      "/harga",
    ],
    [
      "a rounded price for a bare quantity",
      `<div>${box("1.000 Kontak", "Rp138rb", "per bulan")}${box("5.000 Kontak", "Rp249rb", "per bulan")}</div>`,
      "/harga",
    ],
    [
      "a comparison with others",
      `<section><h2>Shop vs competitors</h2><div>${box("Acme", "$20", "per month")}${box("Umbrella", "$30", "per month")}</div></section>`,
      "/pricing",
    ],
    [
      "questions",
      `<details><summary>Biaya?</summary><div>${box("Basic", "Rp299.000", "per bulan")}${box("Pro", "Rp499.000", "per bulan")}</div></details>`,
      "/harga",
    ],
    [
      "quotes from customers",
      `<blockquote><div>${box("Rina", "$20", "per month")}${box("Budi", "$30", "per month")}</div></blockquote>`,
      "/pricing",
    ],
    [
      "a switch between a month and a year",
      `<button>Monthly</button><button>Yearly</button><div>${box("Basic", "$20", "per month")}${box("Pro", "$30", "per month")}</div>`,
      "/pricing",
    ],
  ])("give no price for %s", (_name, body, path) => {
    expect(priced(body, path)).toEqual([]);
  });
});

describe("a currency and a number in separate elements", () => {
  const box = (name: string, price: string) => `<div><h3>${name}</h3><p><span>$</span><span>${price}</span></p><p>per month</p></div>`;
  const html = `<html><body><main><div>${box("Mini", "45")}${box("Plus", "295")}</div></main></body></html>`;

  it("is a price on a page about prices", () => {
    expect(extractOffers(html, "https://shop.example/pricing").offers).toHaveLength(2);
  });

  it("is a price on the page of one product when a period stands next to it", () => {
    expect(extractOffers(html, "https://shop.example/cloud-hosting/").offers).toHaveLength(2);
  });

  it("is only a picture of the product there without a period", () => {
    expect(extractOffers(html.replaceAll("per month", "Invoice"), "https://shop.example/features").offers).toEqual([]);
  });

  it.each(["/", "/id", "/en-us/"])("is only an example on the front page %s", (path) => {
    expect(extractOffers(html, `https://shop.example${path}`).offers).toEqual([]);
  });
});

describe("numbers that are not a price of this seller", () => {
  const data = (value: object) => `<script type="application/ld+json">${JSON.stringify(value)}</script>`;
  const table = (rows: string[][], head: string[]) =>
    `<table><tr>${head.map((cell) => `<th>${cell}</th>`).join("")}</tr>${rows
      .map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join("")}</tr>`)
      .join("")}</table>`;

  it("refuses a monthly price whose name says that it is paid for a year", () => {
    const offer = (name: string, price: string) => ({
      "@type": "Offer",
      name,
      price,
      priceCurrency: "USD",
      priceSpecification: { "@type": "UnitPriceSpecification", price, priceCurrency: "USD", unitText: "per user per month" },
    });
    const offers = [offer("Starter (billed annually)", "9"), offer("Starter (billed monthly)", "12")];
    expect(read(data({ "@type": "SoftwareApplication", name: "Clock", offers }))).toEqual([
      "Starter (billed annually) · per user: refused",
      "Starter (billed monthly) · per user: fixed USD 1200 per_month",
    ]);
  });

  it.each(["/compare", "/compare/brevo", "/calendly-vs-savvycal", "/calendly-alternatives", "/id/alternatif/"])(
    "leaves out the prices of others on %s",
    (path) => {
      const html = table(
        [
          ["Brevo", "$89/month"],
          ["Mailchimp", "$135/month"],
        ],
        ["Tool", "Price"],
      );
      expect(priced(html, path)).toEqual([]);
      expect(priced(html, "/compare-plans")).toHaveLength(2);
    },
  );

  it.each(["$20/month", "Rp", "/mo", "DISKON 53%", "Save 20%"])("does not take %s for a name", (name) => {
    expect(read(card(name, "<p>$20</p><p>per month</p>"))).toEqual([]);
  });

  it("leaves out an example of what somebody earns", () => {
    const rows = [
      ["Annual gross revenue", "$120,000"],
      ["Other tool 10% take", "$12,000"],
      ["Estimated annual earnings", "$96,480"],
    ];
    expect(priced(table(rows, ["Line", "Amount"]))).toEqual([]);
    expect(priced(table([["Revenue plan", "$20/month"]], ["Plan", "Price"]))).toHaveLength(1);
  });

  it("refuses a price without a period in a table when the page shows the same amount per month", () => {
    const html = `${table([["Domain", "Yes", "Yes"]], ["Part", "Centa <p>Rp34.900</p>", "Deca <p>Rp79.900</p>"])}<p>Rp34.900/bulan</p><p>Rp79.900/bulan</p>`;
    expect(priced(html)).toEqual([]);
  });

  it("does not call the price of a domain or of hosting a single payment", () => {
    expect(priced(table([[".academy", "Rp 625.000"]], ["Domain", "Harga"]))).toEqual([]);
    const offers = [{ "@type": "Offer", name: "Growth", price: 824900, priceCurrency: "IDR" }];
    expect(priced(data({ "@type": "Product", name: "Agency hosting", offers }))).toEqual([]);
    expect(priced(data({ "@type": "Product", name: "Office chair", offers }))).toEqual(["Growth: fixed IDR 824900 once"]);
  });

  it.each(["Biaya Transaksi Virtual Account", "Transaction fees", "Payout fee"])("leaves out a table under %s", (heading) => {
    const fees = table([["Bank Lainnya", "Rp 2.500"]], ["Metode", "Biaya"]);
    expect(priced(`<section><div><h3>${heading}</h3></div><div>${fees}</div></section>`)).toEqual([]);
    expect(priced(`<section><div><h3>Harga cetak</h3></div><div>${fees}</div></section>`)).toHaveLength(1);
  });

  it("does not pick one of the plans when each column has a price of its own", () => {
    const rows = [
      ["Kartu nama", "Rp 2.500", "Rp 1.000"],
      ["Brosur", "Rp 3.500", "Rp 3.000"],
    ];
    expect(priced(table(rows, ["Barang", "Free", "Plus"]))).toEqual([]);
    expect(priced(table(rows, ["Barang", "Harga", "Harga normal"]))).toHaveLength(2);
  });

  it("refuses the rate of an open volume tier", () => {
    const rows = [
      ["0 hours+", "$0.25"],
      ["1 GB+", "$0.50"],
      ["Pro+", "$20.00"],
    ];
    expect(priced(table(rows, ["Volume", "Price"]))).toEqual(["Pro+: fixed USD 2000 once"]);
  });

  it("does not call a certificate a single payment when the page says no period", () => {
    const boxes = ["EV SSL", "Wildcard SSL"].map((name) => `<li><h2>${name}</h2><div>Rp8.199.000</div></li>`).join("");
    expect(priced(`<ul>${boxes}</ul>`)).toEqual([]);
    expect(priced(`<ul>${boxes.replaceAll("SSL", "chair")}</ul>`)).toHaveLength(2);
  });

  it.each(["/marketplace/", "/id/app-store", "/partners/directory"])("leaves out what others sell on %s", (path) => {
    const boxes = ["Alcove", "Arish"].map((name) => `<li><h4>${name}</h4><div>$69 USD</div></li>`).join("");
    expect(priced(`<ul>${boxes}</ul>`, path)).toEqual([]);
    expect(priced(`<ul>${boxes}</ul>`, "/themes/")).toHaveLength(2);
  });

  it.each(["Domain .com", ".co.id", ".id 2 Karakter", ".ai.id (> 3 Karakter)"])("knows that %s is paid for each year", (name) => {
    expect(priced(table([[name, "Rp 139.000"]], ["Product", "Harga"]))).toEqual([]);
  });

  it("does not take a course about .NET for a domain", () => {
    expect(priced(table([[".NET course", "Rp 139.000"]], ["Product", "Harga"]))).toHaveLength(1);
  });

  it("refuses a price for an amount of something", () => {
    const rows = [
      ["Additional disk", "per 1 GB", "Rp1.650"],
      ["Server", "2 vCPU", "Rp80.000"],
    ];
    expect(priced(table(rows, ["Item", "Details", "Harga/bulan"]))).toEqual(["Server: fixed IDR 80000 per_month"]);
  });

  it("does not take the cells of a comparison for the price of the plan above them", () => {
    const cells = ["$49.50", "$29.50"]
      .map((price) => `<div role="row"><div role="cell" data-plan="Essential">${price}</div></div>`)
      .join("");
    expect(priced(cells)).toEqual([]);
    expect(priced('<div data-plan="Essential">$49.50</div>')).toHaveLength(1);
  });

  it("does not call a price a single payment on a page that sells subscriptions", () => {
    const addon = card("Extra user", "<p>Harga</p><p>Rp 69.900</p>");
    for (const text of ["Harga paket berlangganan mulai dari yang kecil.", "Rp 159.000 / bulan", "Billed monthly or yearly"]) {
      expect(priced(`<p>${text}</p>${addon}`), text).toEqual([]);
    }
    expect(priced(`<p>Berlangganan newsletter kami.</p>${addon}`)).toHaveLength(1);
    expect(priced(`<p>Rp 159.000 / bulan</p>${addon}`, "/toko")).toHaveLength(1);
    expect(priced(`<p>Rp 159.000 / bulan</p>${card("Setup", "<p>Rp 69.900</p><p>Sekali bayar</p>")}`)).toHaveLength(1);
  });

  it("leaves out a table of invoices or customers, and names that are a month", () => {
    expect(priced(table([["INV-7761", "$3,930", "Overdue"]], ["Invoice", "Amount", "Status"]))).toEqual([]);
    expect(priced(table([["cst_ac66", "$1,600"]], ["Customer", "Amount"]))).toEqual([]);
    expect(priced(table([["Apr 2026", "$304"]], ["Period", "Amount"]))).toEqual([]);
    expect(priced(table([["Rack-200", "$304"]], ["Item", "Price"]))).toHaveLength(1);
  });

  it.each(["/lowongan", "/id/careers/sales", "/docs/billing", "/blog/launch"])(
    "does not look for things to buy in the text of %s",
    (path) => {
      const boxes = ["Kasir", "Perawat"].map((name) => `<li><h3>${name}</h3><p>Rp 3.000.000</p></li>`).join("");
      expect(priced(`<ul>${boxes}</ul>`, path)).toEqual([]);
    },
  );
});

describe("a monthly price in the data that the page explains", () => {
  const plan = (price: string) =>
    `<script type="application/ld+json">${JSON.stringify({
      "@type": "SoftwareApplication",
      name: "Desk",
      offers: [{ "@type": "Offer", name: "Pro", price, priceCurrency: "USD", priceSpecification: { price, unitText: "month" } }],
    })}</script>`;

  it("is refused when the page says that it is billed by year", () => {
    for (const text of [
      "<h3>$79 / month billed yearly</h3>",
      "<p>$79 / mo</p><p>billed yearly</p>",
      "<b>Pro</b><i>$79/mo</i><i>Billed annually</i>",
    ]) {
      expect(read(plan("79") + text), text).toEqual(["Pro: refused"]);
    }
  });

  it("is refused when other words or the seat stand in between", () => {
    const texts = [
      "<b>$79</b><i>per month</i><p>Up to 6 users</p><p>Billed annually at $948</p>",
      "<b>$79</b><i>per month / per user billed annually</i>",
      "<b>$79 per month</b><i>/ per user billed annually</i>",
    ];
    for (const text of texts) expect(read(plan("79") + text), text).toEqual(["Pro: refused"]);
  });

  it("stays when the page bills it by month, or bills another price by year", () => {
    for (const text of [
      "<p>$79 / mo</p><p>billed monthly</p>",
      "<p>$79 / mo</p><p>or $59 / mo billed yearly</p>",
      "<p>$59 / mo</p><p>billed yearly</p>",
    ]) {
      expect(read(plan("79") + text), text).toEqual(["Pro: fixed USD 7900 per_month"]);
    }
  });

  it("says for what it is when the page does", () => {
    expect(read(`${plan("19")}<h3>Pro</h3><p>$19 /agent/month</p>`)).toEqual(["Pro · per agent: fixed USD 1900 per_month"]);
    expect(read(`${plan("19")}<p>$19 /agent/month</p><p>$19/month</p>`)).toEqual(["Pro: fixed USD 1900 per_month"]);
  });
});

describe("a website that sells by month", () => {
  const page = (path: string, body: string) => {
    const url = `https://shop.example${path}`;
    return { url, ...extractOffers(`<html><body>${body}</body></html>`, url) };
  };
  const site = (...pages: ReturnType<typeof page>[]) =>
    mergeSiteOffers(pages)
      .filter(({ price }) => price.priceType !== "quote_only")
      .map(({ title }) => title)
      .sort();
  const plans = page("/pricing", card("Pro", "<p>$20</p><p>per month</p>"));
  const example = card("New lead", "<p>$12,000</p>");

  it("does not offer the numbers of an example without a period", () => {
    expect(site(page("/", example), plans)).toEqual(["Pro"]);
    expect(site(page("/", example))).toEqual(["New lead"]);
  });

  it("does not offer a range in the data without a period", () => {
    const range = (lowPrice: string) =>
      `<script type="application/ld+json">${JSON.stringify({
        "@type": "Service",
        name: "Metrics",
        offers: { "@type": "AggregateOffer", lowPrice, highPrice: "749", priceCurrency: "USD" },
      })}</script>`;
    for (const low of ["0", "49"]) {
      expect(site(page("/metrics", range(low)), plans), low).toEqual(["Pro"]);
      expect(site(page("/metrics", range(low))), low).toEqual(["Metrics"]);
    }
  });

  it("keeps what is clearly paid once", () => {
    expect(site(page("/", card("Setup", "<p>$90</p><p>One-time payment</p>")), plans)).toEqual(["Pro", "Setup"]);
    const free = page("/", card("Trial", "<p>$0</p>"));
    expect(site(free, plans)).toContain("Pro");
  });
});

describe("a range in the data without a period", () => {
  const range = (type: string, name: string) =>
    `<script type="application/ld+json">${JSON.stringify({
      "@type": type,
      name,
      offers: { "@type": "AggregateOffer", lowPrice: "49", highPrice: "749", priceCurrency: "USD" },
    })}</script>`;

  it.each([
    ["SoftwareApplication", "Metrics"],
    ["Product", "Cheap domain"],
    ["Product", "Bulk Domain Registration"],
  ])("is not a single payment for a %s called %s", (type, name) => {
    expect(priced(range(type, name))).toEqual([]);
  });

  it("stays for things in a shop", () => {
    expect(priced(range("Product", "Oak table"))).toHaveLength(1);
  });
});
