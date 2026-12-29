import { describe, expect, it } from "vitest";
import { findBuyLinks } from "../src/found-links.js";
import { page, world } from "./world.js";

const HOME = "https://www.shop.example/";
const link = (href: string, text: string) => `<a href="${href}">${text}</a>`;
const find = (...links: string[]) => findBuyLinks([{ url: HOME, html: page("Shop", links.join("")) }], "shop.example");
const addresses = (...links: string[]) => find(...links).map(({ to }) => to);

describe("addresses to buy that a website already has", () => {
  it("puts paying first, then signing up, WhatsApp, the price page and email", () => {
    const all = [
      link("mailto:sales@shop.example?subject=Hi", "Email us"),
      link("/pricing", "Pricing"),
      link("https://wa.me/6281234567890?text=Halo", "Chat"),
      link("https://app.shop.example/signup", "Get started"),
      link("/checkout", "Buy now"),
    ];
    expect(addresses(...all)).toEqual([
      "https://www.shop.example/checkout",
      "https://app.shop.example/signup",
      "https://wa.me/6281234567890",
    ]);
    expect(addresses(...all.slice(0, 2))).toEqual(["https://www.shop.example/pricing", "mailto:sales@shop.example"]);
  });

  it("says what the link is called and where it was found", () => {
    expect(find(link("/signup", "  Start free\n trial "))).toEqual([
      { to: "https://www.shop.example/signup", label: "Start free trial", sourceUrl: HOME },
    ]);
    expect(find(link("/signup", "<svg></svg>"))).toMatchObject([{ label: "" }]);
  });

  it("knows a button by its words when the address says nothing, also in Indonesian", () => {
    expect(addresses(link("/go/42", "Get started"))).toEqual(["https://www.shop.example/go/42"]);
    expect(addresses(link("/a", "Daftar sekarang"), link("/b", "Pesan sekarang"))).toEqual([
      "https://www.shop.example/b",
      "https://www.shop.example/a",
    ]);
  });

  it("marks another website, and puts it behind the seller's own", () => {
    const result = find(
      link("https://buy.pay.example/x", "Buy now"),
      link("https://www.tokopedia.com/shop", "Tokopedia"),
      link("/signup", "Sign up"),
    );
    expect(result.map(({ to, elsewhere }) => [to, elsewhere])).toEqual([
      ["https://www.shop.example/signup", undefined],
      ["https://buy.pay.example/x", true],
      ["https://www.tokopedia.com/shop", true],
    ]);
    expect(find(link("https://notshop.example/signup", "Sign up"))).toMatchObject([{ elsewhere: true }]);
  });

  it.each([
    ["signing in", "/login", "Log in"],
    ["the documentation", "/docs/get-started", "Get started"],
    ["an article", "/blog/buy", "Buy or build?"],
    ["a partner program", "/partners/signup", "Sign up"],
    ["a part of the same page", "#pricing", "Get started"],
    ["the home page", "/", "Get started"],
    ["sharing on WhatsApp", "https://wa.me/?text=Look", "Share"],
    ["a program", "javascript:buy()", "Buy now"],
    ["an address without encryption", "http://www.shop.example/checkout", "Buy now"],
    ["a name in front of the address", "https://shop.example@evil.example/checkout", "Buy now"],
    ["an ordinary page", "/about", "About us"],
    ["an invitation to look", "/projects", "Check out more example projects"],
    ["the settings of a customer", "https://app.shop.example/settings/plan?offer=ca", "Get started"],
    ["the bills of a customer", "https://app.shop.example/billing/checkout/extra-seats", "add more here"],
    ["joining as somebody who works for buyers", "/auth/register/freelancer", "Daftar Sebagai Freelancer"],
    ["a template", "/templates-sub-category/registration", "Registration"],
  ])("leaves out %s", (_name, href, text) => {
    expect(find(link(href, text))).toEqual([]);
  });

  it("reads the number in both forms of a WhatsApp address", () => {
    expect(addresses(link("https://api.whatsapp.com/send?phone=6281234567890&text=Halo", "WA"))).toEqual(["https://wa.me/6281234567890"]);
    expect(addresses(link("https://wa.me/+62 812-3456-7890", "WA"))).toEqual(["https://wa.me/6281234567890"]);
  });

  it.each([
    "https://wa.me/message/A1234567890BCD",
    "https://wa.me/qr/A1234567890BCD",
    "https://wa.me/c/6281234567890",
    "https://api.whatsapp.com/message/A1234567890BCD",
  ])("does not read a number from the code in %s", (href) => {
    expect(find(link(href, "Pesan"))).toEqual([]);
  });

  it("proposes only a mailbox that buyers may write to, and marks one at another domain", () => {
    const mailboxes = ["privacy", "jobs", "support", "abuse", "jane.doe"].map((name) => link(`mailto:${name}@shop.example`, "Email"));
    expect(find(...mailboxes)).toEqual([]);
    expect(find(link("mailto:Hello@mail.shop.example", "Email"))).toEqual([
      { to: "mailto:Hello@mail.shop.example", label: "Email", sourceUrl: HOME },
    ]);
    expect(find(link("mailto:hello@webagency.example", "Website by Web Agency"))).toMatchObject([{ elsewhere: true }]);
    const data = { contactPoint: { contactType: "sales", email: "jane@reseller.example" } };
    expect(find(`<script type="application/ld+json">${JSON.stringify(data)}</script>`)).toMatchObject([
      { to: "mailto:jane@reseller.example", elsewhere: true },
    ]);
  });

  it("reads the email address for sales from the data behind a page, and not the one for support", () => {
    const data = (points: object[]) =>
      `<script type="application/ld+json">${JSON.stringify({ "@type": "Organization", contactPoint: points })}</script>`;
    const support = { "@type": "ContactPoint", contactType: "customer support", email: "help@shop.example" };
    const sales = { "@type": "ContactPoint", contactType: "Sales", email: "mailto:sales@shop.example" };
    expect(find(data([support, sales]))).toEqual([{ to: "mailto:sales@shop.example", label: "", sourceUrl: HOME }]);
    expect(find(data([support]))).toEqual([]);
    expect(find('<script type="application/ld+json">{broken</script>', link("/signup", "Sign up"))).toHaveLength(1);
  });

  it("counts one address once, without marks for advertising", () => {
    expect(addresses(link("/signup?utm_source=top", "Sign up"), link("/signup#form", "Sign up"), link("/signup?ref=x", "Sign up"))).toEqual(
      ["https://www.shop.example/signup"],
    );
  });

  it("puts an address for one plan last, because it does not fit every price", () => {
    const found = addresses(
      link("/signup?plan=pro&locale=en", "Sign up"),
      link("/signup?pricing_tier=free", "Sign up"),
      link("/pricing", "Pricing"),
    );
    expect(found).toEqual([
      "https://www.shop.example/pricing",
      "https://www.shop.example/signup?plan=pro&locale=en",
      "https://www.shop.example/signup?pricing_tier=free",
    ]);
  });

  it("trusts the address more than the words of a button", () => {
    expect(addresses(link("/news-item", "Try it now"), link("/news-item", "Try it now"), link("/signup", "Join"))[0]).toBe(
      "https://www.shop.example/signup",
    );
  });

  it("knows a sign-up page with something behind its name", () => {
    expect(find(link("https://auth.shop.example/users/sign_up_new", "Go"))).toHaveLength(1);
  });

  it("counts an address with and without a slash at the end once", () => {
    expect(addresses(link("/pricing", "Pricing"), link("/pricing/", "Pricing"))).toEqual(["https://www.shop.example/pricing"]);
  });

  it("prefers an address that is not about one plan, and then the one used most", () => {
    expect(addresses(link("/signup?plan=pro", "Sign up"), link("/signup", "Sign up"))[0]).toBe("https://www.shop.example/signup");
    expect(addresses(link("/register", "Register"), link("/signup", "Sign up"), link("/signup", "Start"))[0]).toBe(
      "https://www.shop.example/signup",
    );
  });

  it("comes with the content that is read from a website", async () => {
    const { reader, web } = world();
    const home = "https://shop.example/";
    web.set(home, page("Harbor Shop", `<h1>Harbor Shop</h1>${link("/pricing", "Pricing")}`));
    web.set(`${home}pricing`, page("Pricing", `<h1>Plans</h1><p>Text</p>${link("/checkout", "Buy now")}`));
    expect((await reader.read(home)).foundLinks).toEqual([
      { to: `${home}checkout`, label: "Buy now", sourceUrl: `${home}pricing` },
      { to: `${home}pricing`, label: "Pricing", sourceUrl: home },
    ]);
  });
});
