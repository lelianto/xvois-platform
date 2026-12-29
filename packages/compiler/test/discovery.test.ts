import { describe, expect, it } from "vitest";
import { crawlSite, discoverSite, extractPage, type FetchLike } from "../src/index.js";
import type { DnsResolver } from "@xvois/shared";

const publicResolver: DnsResolver = async () => ["93.184.216.34"];
const NOW = "2026-01-01T00:00:00.000Z";

const HOME_HTML = `<!doctype html>
<html><head>
  <title>Harbor Hotel</title>
  <link rel="canonical" href="https://site.example/">
  <link rel="service-desc" href="/openapi.json">
  <script type="application/ld+json">{"@context":"https://schema.org","@type":"Hotel","name":"Harbor Hotel","@graph":[{"@type":"Offer","price":"80"}]}</script>
</head><body>
  <h1>Harbor Hotel</h1>
  <p>Rooms from 80 USD.</p>
  <a href="/rooms">Rooms</a>
  <a href="/private/secret">Staff</a>
</body></html>`;

const ROOMS_HTML = `<!doctype html><html><head><title>Rooms</title></head><body><h1>Rooms</h1><p>Single room 80 USD.</p></body></html>`;
const SECRET_HTML = `<!doctype html><html><head><title>Secret</title></head><body><p>Staff only.</p></body></html>`;

const ROBOTS = `User-agent: *\nDisallow: /private\nSitemap: https://site.example/sitemap.xml\n`;

interface Route {
  body: string;
  type: string;
  status?: number;
}

function pageFetch(routes: Record<string, Route>): FetchLike {
  return async (url) => {
    const route = routes[url];
    const headers: Record<string, string> = { "content-type": route?.type ?? "text/html; charset=utf-8" };
    return {
      url,
      status: route?.status ?? (route ? 200 : 404),
      headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
      text: async () => route?.body ?? "not found",
    };
  };
}

function baseRoutes(): Record<string, Route> {
  return {
    "https://site.example/robots.txt": { body: ROBOTS, type: "text/plain" },
    "https://site.example/sitemap.xml": {
      body: `<?xml version="1.0"?><urlset><url><loc>https://site.example/</loc></url><url><loc>https://site.example/rooms</loc></url><url><loc>https://other.example/out</loc></url></urlset>`,
      type: "application/xml",
    },
    "https://site.example/": { body: HOME_HTML, type: "text/html" },
    "https://site.example/rooms": { body: ROOMS_HTML, type: "text/html" },
    "https://site.example/private/secret": { body: SECRET_HTML, type: "text/html" },
    "https://site.example/.well-known/agent-card.json": {
      body: JSON.stringify({
        name: "Harbor Agent",
        skills: [{ id: "booking_help", name: "Booking help", description: "Answers booking questions." }],
      }),
      type: "application/json",
    },
    "https://site.example/.well-known/api-catalog": {
      body: JSON.stringify({
        linkset: [{ anchor: "https://site.example/api", "service-desc": [{ href: "/openapi.json", type: "application/openapi+json" }] }],
      }),
      type: "application/linkset+json",
    },
    "https://site.example/.well-known/ai": {
      body: JSON.stringify({ name: "Harbor", endpoints: [{ url: "/ai" }] }),
      type: "application/json",
    },
    "https://site.example/openapi.json": {
      body: JSON.stringify({
        openapi: "3.1.0",
        servers: [{ url: "https://site.example" }],
        paths: {
          "/api/rooms": {
            get: {
              operationId: "listRooms",
              summary: "List rooms",
              parameters: [{ name: "guests", in: "query", required: false, schema: { type: "number" } }],
            },
          },
          "/api/public-flag": {
            get: { operationId: "listPublicFlag", summary: "Public flag op", "x-access": "Public; enabled by a feature flag" },
          },
          "/api/rooms/{id}": { get: { operationId: "getRoom", summary: "Room detail" } },
        },
      }),
      type: "application/json",
    },
  };
}

describe("robots.txt and crawl", () => {
  it("skips disallowed paths and records sitemaps", async () => {
    const result = await crawlSite("https://site.example/", {
      fetchImpl: pageFetch(baseRoutes()),
      resolver: publicResolver,
      maxPages: 5,
      maxDepth: 1,
      respectRobots: true,
    });
    const urls = result.snapshots.map((page) => page.url);
    expect(urls).toContain("https://site.example/");
    expect(urls).toContain("https://site.example/rooms");
    expect(urls).not.toContain("https://site.example/private/secret");
    expect(result.skipped.some((item) => item.url === "https://site.example/private/secret" && item.reason === "ROBOTS_DISALLOWED")).toBe(
      true,
    );
    expect(result.robots.present).toBe(true);
    expect(result.robots.sitemaps).toEqual(["https://site.example/sitemap.xml"]);
  });

  it("blocks the crawl when the start page is disallowed", async () => {
    const routes = baseRoutes();
    routes["https://site.example/robots.txt"] = { body: "User-agent: *\nDisallow: /\n", type: "text/plain" };
    await expect(
      crawlSite("https://site.example/", { fetchImpl: pageFetch(routes), resolver: publicResolver, respectRobots: true }),
    ).rejects.toMatchObject({ code: "BLOCKED_BY_ROBOTS" });
  });
});

describe("universal website discovery adapters", () => {
  async function runDiscovery(routes: Record<string, Route>) {
    const crawl = await crawlSite("https://site.example/", {
      fetchImpl: pageFetch(routes),
      resolver: publicResolver,
      maxPages: 5,
      maxDepth: 1,
    });
    const pages = crawl.snapshots.map((snapshot) => extractPage(snapshot.html, snapshot.url));
    const result = await discoverSite({
      startUrl: "https://site.example/",
      pages,
      options: { robots: crawl.robots, now: NOW, fetch: { fetchImpl: pageFetch(routes), resolver: publicResolver } },
    });
    return { pages, result };
  }

  it("runs every adapter, keeps provenance, and maps A2A, OpenAPI, schema.org, sitemap and HTML findings", async () => {
    const { pages, result } = await runDiscovery(baseRoutes());

    expect(pages[0]?.canonicalUrl).toBe("https://site.example/");
    expect(pages[0]?.schemaTypes).toEqual(["Hotel", "Offer"]);

    const adapters = Object.fromEntries(result.report.adapters.map((item) => [item.adapter, item]));
    expect(adapters["xvois-manifest"]?.status).toBe("not_found");
    expect(adapters["well-known.agent-card"]?.status).toBe("ok");
    expect(adapters["well-known.api-catalog"]?.status).toBe("ok");
    expect(adapters["well-known.ai"]?.status).toBe("ok");
    expect(adapters["well-known.ai"]?.detail).toContain("Experimental");
    expect(adapters.sitemap?.status).toBe("ok");
    expect(adapters["schema-org"]?.status).toBe("ok");
    expect(adapters.openapi?.status).toBe("ok");
    expect(adapters.html?.status).toBe("ok");

    expect(result.report.schemaTypes).toEqual(["Hotel", "Offer"]);
    expect(result.report.sitemapUrls).toEqual(["https://site.example/", "https://site.example/rooms"]);

    const a2a = result.capabilities.find((item) => item.id === "a2a_booking_help");
    expect(a2a).toBeDefined();
    expect(a2a?.invocation.kind).toBe("a2a_skill");
    expect(a2a?.source.adapter).toBe("well-known.agent-card");
    expect(a2a?.permissions[0]?.requiresApproval).toBe(true);
    expect(a2a?.riskLevel).toBe("medium");

    const api = result.capabilities.find((item) => item.id === "api_listrooms");
    expect(api).toBeDefined();
    expect(api?.invocation).toEqual({ kind: "api_read", url: "https://site.example/api/rooms", method: "GET" });
    expect(api?.source.adapter).toBe("openapi");
    expect(api?.inputSchema.properties?.guests?.type).toBe("number");
    expect(api?.inputSchema.additionalProperties).toBe(false);
    const publicFlag = result.capabilities.find((item) => item.id === "api_listpublicflag");
    expect(publicFlag?.execution.params?.access).toBe("public");
    expect(result.capabilities.some((item) => item.id === "api_getroom")).toBe(false);

    const home = result.capabilities.find((item) => item.id === "read_site_overview");
    expect(home?.source.adapter).toBe("html");
    expect(home?.irVersion).toBe("0.3.0");
    expect(home?.confidence).toBeGreaterThan(0);
    expect(home?.execution.adapter).toBe("html-read");
    expect(home?.verification.strategy).toBe("read_text");
  });

  it("consumes a native XVOIS manifest when the site publishes one", async () => {
    const routes = baseRoutes();
    const native = {
      irVersion: "0.2.0",
      id: "native_rooms",
      name: "Native rooms",
      description: "Rooms from the site's own manifest.",
      version: "1.0.0",
      inputSchema: { type: "object", properties: {}, required: [] },
      outputSchema: { type: "object" },
      invocation: { kind: "read_page", pageUrl: "https://site.example/rooms" },
      preconditions: [],
      permissions: [{ scope: "site:read", reason: "Reads public page.", requiresApproval: false }],
      riskLevel: "low",
      evidence: [],
      source: { adapter: "xvois-manifest", url: "https://site.example/capabilities.json" },
      confidence: 1,
      execution: { adapter: "html-read" },
      verification: { strategy: "read_text", description: "Read page text." },
      status: "verified",
    };
    routes["https://site.example/capabilities.json"] = {
      body: JSON.stringify({ schemaVersion: "0.2.0", published: [native, { broken: true }], heldBack: [] }),
      type: "application/json",
    };
    const { result } = await runDiscovery(routes);
    const capability = result.capabilities.find((item) => item.id === "native_rooms");
    expect(capability?.source.adapter).toBe("xvois-manifest");
    expect(capability?.status).toBe("verified");
    const adapter = result.report.adapters.find((item) => item.adapter === "xvois-manifest");
    expect(adapter?.status).toBe("ok");
    expect(adapter?.findings).toEqual(["native_rooms"]);
  });

  it("continues with HTML discovery when other adapters fail or are missing", async () => {
    const routes: Record<string, Route> = {
      "https://site.example/": { body: HOME_HTML, type: "text/html" },
      "https://site.example/rooms": { body: ROOMS_HTML, type: "text/html" },
      "https://site.example/.well-known/agent-card.json": { body: "{not json", type: "application/json" },
      "https://site.example/.well-known/api-catalog": { body: "{}", type: "application/json" },
      "https://site.example/sitemap.xml": { body: "<urlset><loc>broken</loc></urlset>", type: "application/xml" },
    };
    const { result } = await runDiscovery(routes);
    const adapters = Object.fromEntries(result.report.adapters.map((item) => [item.adapter, item]));
    expect(result.report.adapters.some((item) => item.adapter === "well-known.agent-card" && item.status === "failed")).toBe(true);
    expect(adapters["well-known.api-catalog"]?.status).toBe("failed");
    expect(adapters.html?.status).toBe("ok");
    expect(result.capabilities.some((item) => item.id === "read_site_overview")).toBe(true);
  });
});
