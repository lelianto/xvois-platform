import { describe, expect, it } from "vitest";
import { createContentStore, type SiteContent } from "../src/content-store.js";
import { hasMixedScripts, isLookalikeDomain, readDomain } from "../src/names.js";
import { clientKey } from "../src/limits.js";
import { createWebsiteReader } from "../src/website-reader.js";
import { MemoryStore } from "@xvois/store";
import { DAY, page, product, SHOP, world } from "./world.js";

const HOME = `https://${SHOP}/`;

describe("reading a website", () => {
  it("reads pages and prices, and says what it could not read", async () => {
    const { reader, web } = world();
    web.set(
      HOME,
      page(
        "Harbor Shop",
        `${product("Sea lamp", "80.00")}<h1>Harbor Shop</h1><a href="/app">App</a><a href="/file">F</a><a href="/no">N</a>`,
      ),
    );
    web.set(`${HOME}app`, page("App", "<div id=root></div>"));
    web.set(`${HOME}file`, { type: "application/pdf", body: "%PDF" });
    const content = await reader.read(HOME);
    expect(content).toMatchObject({ siteUrl: HOME, name: "Harbor Shop", lookalike: false });
    expect(content.pages.map(({ url }) => url)).toEqual([HOME]);
    expect(content.offers).toMatchObject([{ title: "Sea lamp", price: { amount: { amount: 8000, currency: "USD" } } }]);
    const reasons = Object.fromEntries(content.skipped.map(({ url, reason }) => [url.replace(HOME, ""), reason]));
    expect(reasons.app).toContain("browser");
    expect(reasons.file).toContain("not a web page");
    expect(reasons.no).toContain("could not be read");
  });

  it("follows the home page to the main address and reads that as the website", async () => {
    const { reader, web } = world();
    web.set(HOME, { status: 301, location: "https://www.shop.example/" });
    web.set("https://www.shop.example/", page("Harbor Shop", '<h1>Welcome</h1><a href="/about">About</a>'));
    web.set("https://www.shop.example/about", page("About", "<p>We sell lamps.</p>"));
    const content = await reader.read(HOME);
    expect(content.siteUrl).toBe("https://www.shop.example/");
    expect(content.pages).toHaveLength(2);
  });

  it("never takes the text of another website that a page leads to", async () => {
    const { reader, web } = world();
    web.set(HOME, page("Harbor Shop", '<h1>Hello</h1><a href="/login">Login</a>'));
    web.set(`${HOME}login`, { status: 302, location: "https://bank.example/" });
    web.set("https://bank.example/", page("Bank", "<h1>Bank</h1><p>Secret offer.</p>"));
    expect(JSON.stringify((await reader.read(HOME)).pages)).not.toContain("Bank");
  });

  it("respects robots.txt and explains it", async () => {
    const { reader, web, requests } = world();
    web.set(`${HOME}robots.txt`, { type: "text/plain", body: "User-agent: *\nDisallow: /returns" });
    expect((await reader.read(HOME)).pages.map(({ url }) => url)).toEqual([HOME]);
    // A page with an approval is not an exception.
    await reader.read(HOME, { needed: [`${HOME}returns`] });
    expect(requests).not.toContain(`${HOME}returns`);
    web.set(`${HOME}robots.txt`, { type: "text/plain", body: "User-agent: *\nDisallow: /" });
    await expect(reader.read(HOME)).rejects.toMatchObject({ code: "BLOCKED_BY_ROBOTS", message: expect.stringContaining("Allow XVOIS") });
  });

  it.each([401, 403, 429])("says that the website refuses programs when it answers %i", async (status) => {
    const { reader, web } = world();
    web.set(HOME, { status });
    const error = await reader.read(HOME).catch((failure: Error) => failure);
    expect(error).toMatchObject({ code: "BLOCKED_BY_WEBSITE", message: expect.stringContaining("XVOIS-Compiler") });
    expect(String(error)).not.toContain("online");
  });

  it("does not call a broken website a refusal", async () => {
    const { reader, web } = world();
    web.set(HOME, { status: 500 });
    await expect(reader.read(HOME)).rejects.toMatchObject({ code: "FETCH_FAILED", message: expect.stringContaining("online") });
  });

  it.each([
    ["an internal address", "https://internal.example/", "BLOCKED_URL"],
    ["an address of this computer", "http://localhost:3000/", "INVALID_URL"],
    ["an IP address", "http://169.254.169.254/", "INVALID_URL"],
    ["another port", "https://shop.example:8443/", "INVALID_URL"],
  ])("refuses %s before a request goes out", async (_name, url, code) => {
    const { reader, requests } = world();
    await expect(reader.read(url)).rejects.toMatchObject({ code });
    expect(requests).toEqual([]);
  });

  it("refuses a home page that leads into an internal network, without telling its address", async () => {
    const { reader, web } = world();
    web.set(HOME, { status: 302, location: "http://internal.example/admin" });
    const error = await reader.read(HOME).catch((failure: Error) => failure);
    expect(String(error)).not.toContain("10.0.0.5");
    expect(error).toMatchObject({ code: "FETCH_FAILED" });
  });

  it("stops after a number of requests, also when a page has very many links", async () => {
    const links = Array.from({ length: 3_000 }, (_item, index) => `<a href="/x${index}">x</a>`).join("");
    const { reader, web, requests } = world({ web: { maxRequests: 20 } });
    web.set(HOME, page("Harbor Shop", `<h1>Hello</h1>${links}`));
    expect((await reader.read(HOME)).pages).toHaveLength(1);
    expect(requests.length).toBeLessThanOrEqual(20);
  });

  it("starts no new request when the time is over", async () => {
    const { reader, hooks, requests } = world({ web: { budgetMs: 150 } });
    hooks.onRequest = () => new Promise((resolve) => setTimeout(resolve, 100));
    await expect(reader.read(HOME)).rejects.toMatchObject({ code: "FETCH_FAILED" });
    expect(requests.length).toBeLessThanOrEqual(3);
  });

  it("keeps an approved page that fails for a moment, and drops one that is gone", async () => {
    const { reader, web, clock } = world();
    const returns = `${HOME}returns`;
    const earlier = await reader.read(HOME);
    clock.now += DAY;
    web.set(returns, { status: 503 });
    const during = await reader.read(HOME, { earlier, needed: [returns] });
    expect(during.pages.find(({ url }) => url === returns)).toEqual(earlier.pages.find(({ url }) => url === returns));
    web.delete(returns);
    const after = await reader.read(HOME, { earlier: during, needed: [returns] });
    expect(after.pages.map(({ url }) => url)).toEqual([HOME]);
  });

  it("reads an approved page that no link leads to any more", async () => {
    const { reader, web } = world();
    web.set(HOME, page("Harbor Shop", "<h1>New home page</h1>"));
    const content = await reader.read(HOME, { needed: [`${HOME}returns`] });
    expect(content.pages.map(({ url }) => url)).toContain(`${HOME}returns`);
  });

  it("keeps the prices of a Markdown page that no link leads to any more", async () => {
    const prices = `${HOME}pricing.md`;
    const body = "# Pricing\n\n| Plan | Price |\n| --- | --- |\n| Team | $19/month |\n";
    const reader = createWebsiteReader({
      resolver: async () => ["93.184.216.34"],
      fetchImpl: async (url) => {
        if (String(url) === prices) return new Response(body, { headers: { "content-type": "text/markdown" } });
        if (String(url) === HOME) return new Response(page("Harbor Shop", "<h1>Home</h1>"), { headers: { "content-type": "text/html" } });
        return new Response("", { status: 404 });
      },
    });
    const { offers } = await reader.read(HOME, { needed: [prices] });
    expect(offers.map(({ title, price }) => [title, price.amount?.amount])).toEqual([["Team", 1900]]);
  });

  it("does not show a name that mixes letters of two scripts", async () => {
    const { reader, web } = world();
    web.set(HOME, page("P\u0430yPal", "<h1>Pay here</h1>"));
    expect(await reader.read(HOME)).toMatchObject({ name: SHOP, lookalike: true });
  });

  it("uses the real address check when no resolver is given", async () => {
    const reader = createWebsiteReader({ fetchImpl: async () => Promise.reject(new Error("must not be called")) });
    await expect(reader.read("http://127.0.0.1/")).rejects.toMatchObject({ code: "INVALID_URL" });
  });
});

describe("names", () => {
  it("finds names that can imitate another one", () => {
    expect(isLookalikeDomain("xn--pypal-4ve.com")).toBe(true);
    expect(isLookalikeDomain("shop.xn--p1ai")).toBe(true);
    expect(isLookalikeDomain("shop.example")).toBe(false);
    expect(hasMixedScripts("Tシャツ Shop 東京")).toBe(false);
    expect(hasMixedScripts("Магазин Lamp")).toBe(false);
    expect(hasMixedScripts("G\u03bfogle")).toBe(true);
  });

  it("reads a domain in the forms people use and nothing else", () => {
    expect(readDomain(" WWW.Shop.example ")?.domain).toBe(SHOP);
    expect(readDomain("bücher.example")?.domain).toBe("xn--bcher-kva.example");
    for (const wrong of ["", "a/b", "shop.example:8443", "user@shop.example", "co.id", "127.0.0.1", "..", "localhost", "x".repeat(300)]) {
      expect(readDomain(wrong), wrong).toBeUndefined();
    }
  });

  it("counts a whole IPv6 network as one client", () => {
    expect(clientKey("2001:db8:1:2:aaaa::1")).toBe(clientKey("2001:0db8:0001:0002:bbbb:cccc::"));
    expect(clientKey("2001:db8:1:3::1")).not.toBe(clientKey("2001:db8:1:2::1"));
    expect(clientKey("2001:db8::1")).toBe("2001:db8:0:0");
    expect(clientKey("9.9.9.9")).toBe("9.9.9.9");
  });
});

describe("content store", () => {
  const big = (letter: string): SiteContent => ({
    siteUrl: HOME,
    name: "Shop",
    lookalike: false,
    readAt: "2026-12-24T08:00:00.000Z",
    pages: Array.from({ length: 25 }, (_item, index) => ({
      url: `${HOME}${index}`,
      title: "t",
      text: `${letter}"\\\n😀`.repeat(20_000),
      observedAt: "2026-12-24T08:00:00.000Z",
    })),
    offers: [],
    skipped: [],
  });

  it("splits large content and returns it exactly", async () => {
    const store = new MemoryStore();
    const id = await createContentStore(store, () => 0).write(big("漢"), "site:x");
    // A second server has no copy in memory.
    expect(await createContentStore(store, () => 0).read(id)).toEqual(big("漢"));
    expect((await store.list("site_content_parts")).length).toBeGreaterThan(5);
  });

  it("shows nothing of a version that is not complete", async () => {
    const store = new MemoryStore();
    const contents = createContentStore(store, () => 0);
    const id = await contents.write(big("a"), "site:x");
    const [part] = await store.list("site_content_parts", { limit: 1 });
    await store.transaction(async (tx) => tx.delete("site_content_parts", part?.id ?? ""));
    expect(await createContentStore(store, () => 0).read(id)).toBeUndefined();
    await contents.remove(id);
    expect(await store.list("site_content_parts")).toEqual([]);
    expect(await contents.read(id)).toBeUndefined();
  });
});
