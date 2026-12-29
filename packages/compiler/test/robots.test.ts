import { describe, expect, it } from "vitest";
import { createRobotsPolicy } from "../src/ingestion/robots.js";

const allows = (rules: string, path: string) => createRobotsPolicy(rules).isAllowed(`https://site.example${path}`);
const forAll = (...rules: string[]) => ["User-agent: *", ...rules].join("\n");

describe("robots.txt rules", () => {
  // The rules that made XVOIS refuse seven websites that allow their home page.
  it.each([
    ["Notion", "Disallow: /*/invite/"],
    ["Trello", "Disallow: */login?"],
    ["ClickUp", "Disallow: /*?attachment_id="],
    ["Freshworks", "Disallow: */thank-you"],
    ["Airtable", "Disallow: /*?referralCode=*"],
    ["Calendly", "Disallow: /*?*"],
    ["Typeform", "Disallow: *?articleSlug*"],
  ])("reads the home page and the prices of %s", (_name, rule) => {
    expect(allows(forAll(rule), "/")).toBe(true);
    expect(allows(forAll(rule), "/pricing")).toBe(true);
  });

  it("follows a rule with a star where it applies", () => {
    expect(allows(forAll("Disallow: /*/invite/"), "/team/invite/abc")).toBe(false);
    expect(allows(forAll("Disallow: */login?"), "/en/login?next=1")).toBe(false);
    expect(allows(forAll("Disallow: /*?sort="), "/shop?sort=price")).toBe(false);
    expect(allows(forAll("Disallow: /a*b*c"), "/a-b-c-d")).toBe(false);
    expect(allows(forAll("Disallow: /a*b*c"), "/a-c-b")).toBe(true);
    expect(allows(forAll("Disallow: /*"), "/pricing")).toBe(false);
  });

  it("lets a dollar sign mean the end of the address", () => {
    const rules = forAll("Disallow: /*.pdf$", "Disallow: /exact$");
    expect(allows(rules, "/")).toBe(true);
    expect(allows(rules, "/files/prices.pdf")).toBe(false);
    expect(allows(rules, "/files/prices.pdf?page=2")).toBe(true);
    expect(allows(rules, "/exact")).toBe(false);
    expect(allows(rules, "/exact/more")).toBe(true);
    // The end must not use the same letters as the start.
    expect(allows(forAll("Disallow: /aba*aba$"), "/aba")).toBe(true);
    expect(allows(forAll("Disallow: /aba*aba$"), "/abaaba")).toBe(false);
    expect(allows(forAll("Disallow: /*$"), "/pricing")).toBe(false);
  });

  it("still refuses a whole website that asks for it", () => {
    expect(allows(forAll("Disallow: /"), "/")).toBe(false);
    expect(allows(forAll("Disallow: /"), "/pricing")).toBe(false);
    expect(allows(forAll("Disallow: *"), "/pricing")).toBe(false);
  });

  it("takes the longest rule, and allows when two are equally long", () => {
    expect(allows(forAll("Disallow: /shop", "Allow: /shop/prices"), "/shop/prices")).toBe(true);
    expect(allows(forAll("Allow: /shop", "Disallow: /shop/admin"), "/shop/admin")).toBe(false);
    expect(allows(forAll("Disallow: /page", "Allow: /page"), "/page")).toBe(true);
  });

  it("matches letters outside English in either spelling", () => {
    expect(allows(forAll("Disallow: /café"), "/caf%C3%A9/menu")).toBe(false);
    expect(allows(forAll("Disallow: /caf%c3%a9"), "/café/menu")).toBe(false);
  });

  it("is quick with a rule made of many stars", () => {
    const rule = `Disallow: /${"*a".repeat(20_000)}b`;
    const start = performance.now();
    expect(allows(forAll(rule), `/${"a".repeat(2_000)}`)).toBe(true);
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe("robots.txt groups", () => {
  it("lets rules for XVOIS replace the rules for everybody", () => {
    expect(allows("User-agent: *\nDisallow: /\n\nUser-agent: XVOIS\nAllow: /", "/pricing")).toBe(true);
    expect(allows("User-agent: *\nDisallow: /\n\nUser-agent: XVOIS\nDisallow:", "/pricing")).toBe(true);
    expect(allows("User-agent: XVOIS\nDisallow: /private\n\nUser-agent: *\nDisallow: /", "/pricing")).toBe(true);
    expect(allows("User-agent: *\nAllow: /\n\nUser-agent: XVOIS\nDisallow: /", "/pricing")).toBe(false);
  });

  it("joins several groups for the same program", () => {
    const rules = "User-agent: xvois\nDisallow: /a\n\nUser-agent: Other\nDisallow: /\n\nUser-agent: XVOIS-Compiler\nDisallow: /b";
    expect(allows(rules, "/a")).toBe(false);
    expect(allows(rules, "/b")).toBe(false);
    expect(allows(rules, "/c")).toBe(true);
  });

  it("does not follow rules for other programs", () => {
    expect(allows("User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nDisallow: /private", "/pricing")).toBe(true);
    expect(allows("User-agent: GPTBot\nDisallow: /", "/pricing")).toBe(true);
  });

  it("shares rules between programs that are named together", () => {
    const rules = "User-agent: GPTBot\nCrawl-delay: 5\nUser-agent: *\nDisallow: /private";
    expect(allows(rules, "/private/a")).toBe(false);
  });

  it("reports the rules that count, and every sitemap", () => {
    const policy = createRobotsPolicy(
      "Sitemap: https://site.example/a.xml\nUser-agent: Other\nDisallow: /\n\nUser-agent: *\nDisallow: /private # secret\nAllow: /private/ok\nSitemap: https://site.example/b.xml",
    );
    expect(policy).toMatchObject({
      present: true,
      disallowed: ["/private"],
      allowed: ["/private/ok"],
      sitemaps: ["https://site.example/a.xml", "https://site.example/b.xml"],
    });
  });

  it("allows everything without a file", () => {
    expect(createRobotsPolicy().isAllowed("https://site.example/any")).toBe(true);
  });
});
