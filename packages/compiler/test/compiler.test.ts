import { describe, expect, it } from "vitest";
import {
  crawlSite,
  discoverCapabilities,
  extractOffers,
  extractPage,
  safeFetchHtml,
  parseCapability,
  transitionStatus,
  type FetchLike,
} from "../src/index.js";
import type { DnsResolver } from "@xvois/shared";

const publicResolver: DnsResolver = async () => ["93.184.216.34"];

const HOME_HTML = `<!doctype html>
<html><head><title>Marrow Point Hotel</title><meta name="description" content="Harbor view rooms"></head>
<body>
  <h1>Marrow Point Hotel</h1>
  <p>We have 12 rooms with harbor views and breakfast included.</p>
  <a href="/rooms">Rooms</a>
  <a href="/contact">Contact</a>
  <a href="https://other.example/outside">Partner</a>
  <form action="/book" method="post"><input name="name"><input name="nights"><button>Book</button></form>
  <form action="/login" method="post"><input name="email"><input name="password" type="password"></form>
</body></html>`;

const ROOMS_HTML = `<!doctype html><html><head><title>Rooms</title></head><body><h1>Rooms</h1><p>Single and double rooms from 80 USD.</p></body></html>`;

function mockFetch(routes: Record<string, { status?: number; html?: string; headers?: Record<string, string> }>): FetchLike {
  return async (url) => {
    const route = routes[url];
    if (!route) return { url, status: 404, headers: { get: () => "text/html" }, text: async () => "not found" };
    const headers = { "content-type": "text/html; charset=utf-8", ...(route.headers ?? {}) };
    return {
      url,
      status: route.status ?? 200,
      headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
      text: async () => route.html ?? "",
    };
  };
}

describe("safeFetchHtml", () => {
  it("re-checks redirects against the SSRF guard", async () => {
    const fetchImpl = mockFetch({
      "https://example.com/": { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" } },
    });
    await expect(safeFetchHtml("https://example.com/", { fetchImpl, resolver: publicResolver })).rejects.toMatchObject({
      code: "BLOCKED_URL",
    });
  });

  it("rejects unsupported content types", async () => {
    const fetchImpl = mockFetch({ "https://example.com/": { html: "{}", headers: { "content-type": "application/json" } } });
    await expect(safeFetchHtml("https://example.com/", { fetchImpl, resolver: publicResolver })).rejects.toMatchObject({
      code: "UNSUPPORTED_CONTENT_TYPE",
    });
  });

  it("stops after too many redirects", async () => {
    const fetchImpl = mockFetch({
      "https://example.com/": { status: 301, headers: { location: "https://example.com/a" } },
      "https://example.com/a": { status: 301, headers: { location: "https://example.com/b" } },
    });
    await expect(safeFetchHtml("https://example.com/", { fetchImpl, resolver: publicResolver, maxRedirects: 1 })).rejects.toMatchObject({
      code: "TOO_MANY_REDIRECTS",
    });
  });
});

describe("crawlSite", () => {
  it("reads an advertised Markdown price table within the crawl budget, without importing raw HTML", async () => {
    const markdown = [
      "# Pricing",
      "",
      "## Transactional Email",
      "",
      "| Plan | Price | Emails/mo | Overage (per 1,000) |",
      "| --- | --- | --- | --- |",
      "| Pro | $20/mo | 50,000 | $0.90 |",
      "| Pro | $35/mo | 100,000 | $0.90 |",
      "",
      '<script type="application/ld+json">{"@type":"Product","name":"Forged"}</script>',
    ].join("\n");
    const fetchImpl = mockFetch({
      "https://example.com/pricing": { html: '<h1>Pricing</h1><a href="/other">Other</a><a href="/pricing.md">Price table</a>' },
      "https://example.com/pricing.md": { html: markdown, headers: { "content-type": "text/markdown" } },
      "https://example.com/other": { html: "<p>Other page</p>" },
    });
    const result = await crawlSite("https://example.com/pricing", { fetchImpl, resolver: publicResolver, maxPages: 2, maxDepth: 1 });
    const [home, prices] = result.snapshots;
    expect(home?.url).toBe("https://example.com/pricing");
    expect(prices?.url).toBe("https://example.com/pricing.md");
    expect(prices?.html).not.toContain("<script");
    const offers = extractOffers(prices!.html, prices!.url).offers;
    expect(offers.map(({ title, price }) => [title, price.amount?.amount, price.billingUnit])).toEqual([
      ["Transactional Email · Pro · 100,000 emails/mo", 3500, "per_month"],
      ["Transactional Email · Pro · 50,000 emails/mo", 2000, "per_month"],
    ]);
    expect(offers[0]?.description).toContain("Overage (per 1,000): $0.90");
  });

  it("crawls same-origin pages within limits", async () => {
    const fetchImpl = mockFetch({
      "https://hotel.example/": { html: HOME_HTML },
      "https://hotel.example/rooms": { html: ROOMS_HTML },
    });
    const result = await crawlSite("https://hotel.example/", { fetchImpl, resolver: publicResolver, maxPages: 2, maxDepth: 1 });
    expect(result.snapshots.map((page) => page.url)).toEqual(["https://hotel.example/", "https://hotel.example/rooms"]);
  });

  it("seeds the crawl with same-origin URLs from sitemap.xml", async () => {
    const fetchImpl = mockFetch({
      "https://hotel.example/": { html: "<html><body><p>Home</p></body></html>" },
      "https://hotel.example/robots.txt": {
        html: "User-agent: *\nAllow: /\nSitemap: https://hotel.example/sitemap.xml\n",
        headers: { "content-type": "text/plain" },
      },
      "https://hotel.example/sitemap.xml": {
        html: "<urlset><url><loc>https://hotel.example/from-sitemap</loc></url><url><loc>https://other.example/x</loc></url></urlset>",
        headers: { "content-type": "application/xml" },
      },
      "https://hotel.example/from-sitemap": { html: "<html><body><p>From sitemap</p></body></html>" },
    });
    const result = await crawlSite("https://hotel.example/", {
      fetchImpl,
      resolver: publicResolver,
      maxPages: 2,
      maxDepth: 0,
    });
    expect(result.snapshots.map((page) => page.url)).toContain("https://hotel.example/from-sitemap");
  });
});

describe("which pages are read first", () => {
  const read = async (...paths: string[]) => {
    const links = paths.map((path) => `<a href="${path}">${path}</a>`).join("");
    const pages = Object.fromEntries(paths.map((path) => [`https://app.example${path}`, { html: "<p>Page</p>" }]));
    const fetchImpl = mockFetch({ "https://app.example/": { html: links }, ...pages });
    const result = await crawlSite("https://app.example/", { fetchImpl, resolver: publicResolver, maxPages: 4, maxDepth: 1 });
    return result.snapshots.map(({ url }) => new URL(url).pathname);
  };

  it("does not spend the budget on the prices in every language", async () => {
    expect(await read("/de/pricing", "/fr/pricing", "/about", "/faq", "/pricing")).toEqual(["/", "/pricing", "/about", "/faq"]);
    expect(await read("/about", "/faq", "/de/pricing", "/fr/pricing")).toEqual(["/", "/de/pricing", "/about", "/faq"]);
  });

  it("reads the page with prices before the others, also when the sitemap named it last", async () => {
    const html = (body: string) =>
      new Response(`<html><head><title>x</title></head><body>${body}</body></html>`, { headers: { "content-type": "text/html" } });
    const others = ["about", "accessibility", "careers", "changelog"];
    for (const sitemap of [false, true]) {
      const fetchImpl = async (input: string | URL | Request) => {
        const { pathname } = new URL(input instanceof Request ? input.url : input);
        if (pathname === "/robots.txt") return new Response("Not found", { status: 404 });
        if (pathname === "/sitemap.xml") {
          if (!sitemap) return new Response("Not found", { status: 404 });
          const urls = [...others, "pricing"].map((name) => `<url><loc>https://app.example/${name}</loc></url>`).join("");
          return new Response(`<?xml version="1.0"?><urlset>${urls}</urlset>`, { headers: { "content-type": "application/xml" } });
        }
        return html([...others, "pricing"].map((name) => `<a href="/${name}">${name}</a>`).join(""));
      };
      const result = await crawlSite("https://app.example/", { fetchImpl, resolver: publicResolver, maxPages: 3, maxDepth: 1 });
      expect(result.snapshots.map(({ url }) => new URL(url).pathname)).toEqual(["/", "/pricing", "/about"]);
    }
  });
});

describe("extractPage and discovery", () => {
  const page = extractPage(HOME_HTML, "https://hotel.example/");

  it("extracts structure and forms", () => {
    expect(page.title).toBe("Marrow Point Hotel");
    expect(page.headings).toEqual(["Marrow Point Hotel"]);
    expect(page.forms).toHaveLength(2);
    expect(page.forms[1]?.hasPasswordField).toBe(true);
  });

  it("discovers candidates with evidence and never promotes them to verified", () => {
    const result = discoverCapabilities([page], "2026-01-01T00:00:00.000Z");
    const ids = result.capabilities.map((capability) => capability.id);
    expect(ids).toContain("read_site_overview");
    expect(ids).toContain("open_site_page");
    expect(ids.some((id) => id.startsWith("submit_form"))).toBe(true);
    expect(result.skipped.some((item) => item.reason.includes("Login"))).toBe(true);
    for (const capability of result.capabilities) {
      expect(capability.status).toBe("discovered");
      expect(capability.evidence.length).toBeGreaterThan(0);
      expect(() => parseCapability(capability)).not.toThrow();
    }
  });

  it("blocks skipping statuses", () => {
    const capability = discoverCapabilities([page]).capabilities[0];
    expect(capability).toBeDefined();
    expect(() => transitionStatus(capability!, "verified")).toThrow();
  });

  it("extracts product and offer pricing facts from JSON-LD into page text", () => {
    const html = `<html><head><title>Pricing</title>
      <script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Product","name":"Harbor Pro","description":"Team plan","offers":{"@type":"Offer","price":"19","priceCurrency":"USD"}},{"@type":"Product","name":"Harbor Business","offers":[{"@type":"Offer","price":"69","priceCurrency":"USD"}]}]}</script>
      </head><body><h1>Pricing</h1><p>Simple plans for teams.</p></body></html>`;
    const pricing = extractPage(html, "https://example.com/pricing");
    expect(pricing.schemaTypes).toEqual(["Offer", "Product"]);
    expect(pricing.text).toContain("Structured facts:");
    expect(pricing.text).toContain("Harbor Pro");
    expect(pricing.text).toContain("Harbor Business");
    expect(pricing.text).toContain("19");
    expect(pricing.text).toContain("69");
    expect(pricing.text).toContain("USD");
    expect(pricing.text).toContain("Simple plans for teams.");
  });
});
