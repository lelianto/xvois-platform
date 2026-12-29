import { describe, expect, it } from "vitest";
import { auditSite, type FetchLike } from "../src/index.js";
import type { DnsResolver } from "@xvois/shared";

const publicResolver: DnsResolver = async () => ["93.184.216.34"];

interface Route {
  body: string;
  type: string;
  status?: number;
}

function mockFetch(routes: Record<string, Route>): FetchLike {
  return async (url) => {
    const route = routes[url];
    return {
      url,
      status: route?.status ?? (route ? 200 : 404),
      headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? (route?.type ?? "text/html") : null) },
      text: async () => route?.body ?? "not found",
    };
  };
}

const PAGE = `<!doctype html>
<html><head>
  <title>Harbor Hotel</title>
  <meta name="description" content="Rooms by the harbor">
  <link rel="canonical" href="https://hotel.example/">
  <link rel="service-desc" href="/openapi.json">
  <script type="application/ld+json">{"@context":"https://schema.org","@type":"Hotel","name":"Harbor Hotel"}</script>
  <script>window.toolManager = { registerTool() {} };</script>
</head><body><h1>Harbor Hotel</h1><p>Rooms from 80 USD.</p></body></html>`;

function readyRoutes(): Record<string, Route> {
  return {
    "https://hotel.example/robots.txt": {
      type: "text/plain",
      body: "User-agent: *\nAllow: /\nSitemap: https://hotel.example/sitemap.xml\n",
    },
    "https://hotel.example/sitemap.xml": { type: "application/xml", body: "<urlset><url><loc>https://hotel.example/</loc></url></urlset>" },
    "https://hotel.example/capabilities.json": {
      type: "application/json",
      body: JSON.stringify({ schemaVersion: "0.2.0", published: [], heldBack: [] }),
    },
    "https://hotel.example/": { type: "text/html", body: PAGE },
    "https://hotel.example/openapi.json": {
      type: "application/json",
      body: JSON.stringify({
        openapi: "3.1.0",
        servers: [{ url: "https://hotel.example" }],
        paths: { "/rooms": { get: { operationId: "listRooms", summary: "List rooms", security: [], responses: {} } } },
      }),
    },
    "https://hotel.example/.well-known/agent-card.json": {
      type: "application/json",
      body: JSON.stringify({ name: "Harbor Hotel", skills: [{ id: "rooms", name: "Rooms" }] }),
    },
    "https://hotel.example/llms.txt": { type: "text/plain", body: "# Harbor Hotel\n> Rooms by the harbor\n" },
  };
}

describe("auditSite", () => {
  it("scores a fully agent-ready fixture at 100 and explains every check", async () => {
    const audit = await auditSite("https://hotel.example/", {
      fetchImpl: mockFetch(readyRoutes()),
      resolver: publicResolver,
      maxPages: 1,
      maxDepth: 0,
    });
    expect(audit.maxScore).toBe(100);
    expect(audit.score).toBe(100);
    expect(audit.checks.map((check) => check.id)).toEqual(
      expect.arrayContaining([
        "openapi",
        "a2a_card",
        "xvois_manifest",
        "llms_txt",
        "webmcp",
        "robots",
        "sitemap",
        "schema_org",
        "title_meta",
        "canonical",
        "extractable_text",
      ]),
    );
  });

  it("reports missing signals with actionable detail", async () => {
    const routes: Record<string, Route> = {
      "https://hotel.example/": { type: "text/html", body: "<html><head><title>Plain</title></head><body><p>Hello</p></body></html>" },
    };
    const audit = await auditSite("https://hotel.example/", {
      fetchImpl: mockFetch(routes),
      resolver: publicResolver,
      maxPages: 1,
      maxDepth: 0,
    });
    expect(audit.score).toBeLessThan(100);
    const llms = audit.checks.find((check) => check.id === "llms_txt");
    expect(llms?.passed).toBe(false);
    expect(llms?.detail).toContain("llms.txt");
    const openapi = audit.checks.find((check) => check.id === "openapi");
    expect(openapi?.passed).toBe(false);
  });
});
