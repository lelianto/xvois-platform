import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { crawlSite, discoverSite, extractPage, parseCapability, type FetchLike } from "../src/index.js";
import type { DnsResolver } from "@xvois/shared";

const publicResolver: DnsResolver = async () => ["93.184.216.34"];
const NOW = "2026-01-01T00:00:00.000Z";

const HOME = `<!doctype html><html><head><title>Items</title><link rel="service-desc" href="/openapi.yaml"></head><body><h1>Items</h1></body></html>`;

function mockFetch(routes: Record<string, { type: string; body: string }>): FetchLike {
  return async (url) => {
    const route = routes[url];
    return {
      url,
      status: route ? 200 : 404,
      headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? (route?.type ?? "text/html") : null) },
      text: async () => route?.body ?? "not found",
    };
  };
}

describe("OpenAPI discovery depth", () => {
  it("parses YAML, path-level parameters, constraints, required query parameters, and response schemas", async () => {
    const yaml = await readFile(resolve(process.cwd(), "fixtures/openapi/yaml-params.yaml"), "utf8");
    const routes = {
      "https://site.example/": { type: "text/html", body: HOME },
      "https://site.example/openapi.yaml": { type: "application/yaml", body: yaml },
    };
    const fetchImpl = mockFetch(routes);
    const crawl = await crawlSite("https://site.example/", { fetchImpl, resolver: publicResolver, maxPages: 1, maxDepth: 0 });
    const pages = crawl.snapshots.map((snapshot) => extractPage(snapshot.html, snapshot.url));
    const result = await discoverSite({
      startUrl: "https://site.example/",
      pages,
      options: { now: NOW, robots: crawl.robots, fetch: { fetchImpl, resolver: publicResolver } },
    });
    const capability = result.capabilities.find((item) => item.id === "api_listitems");
    expect(capability).toBeDefined();
    expect(capability?.invocation).toEqual({ kind: "api_read", url: "https://site.example/v1/items", method: "GET" });
    expect(capability?.inputSchema.required).toEqual(["limit"]);
    expect(capability?.inputSchema.properties?.limit).toMatchObject({
      type: "integer",
      minimum: 1,
      maximum: 50,
      default: 20,
    });
    expect(capability?.outputSchema.properties?.items).toBeDefined();
  });

  it("accepts JSON specs with x-access public flags", async () => {
    const json = await readFile(resolve(process.cwd(), "fixtures/openapi/public-flag.json"), "utf8");
    const routes = {
      "https://site.example/": { type: "text/html", body: HOME.replace("/openapi.yaml", "/openapi.json") },
      "https://site.example/openapi.json": { type: "application/json", body: json },
    };
    const fetchImpl = mockFetch(routes);
    const crawl = await crawlSite("https://site.example/", { fetchImpl, resolver: publicResolver, maxPages: 1, maxDepth: 0 });
    const pages = crawl.snapshots.map((snapshot) => extractPage(snapshot.html, snapshot.url));
    const result = await discoverSite({
      startUrl: "https://site.example/",
      pages,
      options: { now: NOW, robots: crawl.robots, fetch: { fetchImpl, resolver: publicResolver } },
    });
    const capability = result.capabilities.find((item) => item.id === "api_getpublicreport");
    expect(capability?.execution.params?.access).toBe("public");
    expect(capability?.inputSchema.properties?.format).toMatchObject({ type: "string", enum: ["json", "csv"] });
    expect(capability?.outputSchema.properties?.nullableNote?.type).toEqual(["string", "null"]);
    expect(() => parseCapability(capability)).not.toThrow();
  });

  it("records a malformed YAML spec as an adapter failure without stopping discovery", async () => {
    const malformed = await readFile(resolve(process.cwd(), "fixtures/openapi/malformed.yaml"), "utf8");
    const routes = {
      "https://site.example/": { type: "text/html", body: HOME },
      "https://site.example/openapi.yaml": { type: "application/yaml", body: malformed },
    };
    const fetchImpl = mockFetch(routes);
    const crawl = await crawlSite("https://site.example/", { fetchImpl, resolver: publicResolver, maxPages: 1, maxDepth: 0 });
    const pages = crawl.snapshots.map((snapshot) => extractPage(snapshot.html, snapshot.url));
    const result = await discoverSite({
      startUrl: "https://site.example/",
      pages,
      options: { now: NOW, robots: crawl.robots, fetch: { fetchImpl, resolver: publicResolver } },
    });
    const openapi = result.report.adapters.find((adapter) => adapter.adapter === "openapi");
    expect(openapi?.status).toBe("failed");
    expect(result.capabilities.some((item) => item.id === "read_site_overview")).toBe(true);
  });

  it("rejects YAML alias bombs before expanding them", async () => {
    const aliases = Array.from({ length: 30 }, () => "*base").join(", ");
    const bomb = [
      'openapi: "3.1.0"',
      "info:",
      "  title: Alias Bomb",
      '  version: "1.0.0"',
      'x-base: &base "x"',
      `x-refs: [${aliases}]`,
      "paths:",
      "  /items:",
      "    get:",
      "      operationId: listItems",
      "      summary: List items",
      "      security: []",
      "      responses: {}",
    ].join("\n");
    const routes = {
      "https://site.example/": { type: "text/html", body: HOME },
      "https://site.example/openapi.yaml": { type: "application/yaml", body: bomb },
    };
    const fetchImpl = mockFetch(routes);
    const crawl = await crawlSite("https://site.example/", { fetchImpl, resolver: publicResolver, maxPages: 1, maxDepth: 0 });
    const pages = crawl.snapshots.map((snapshot) => extractPage(snapshot.html, snapshot.url));
    const result = await discoverSite({
      startUrl: "https://site.example/",
      pages,
      options: { now: NOW, robots: crawl.robots, fetch: { fetchImpl, resolver: publicResolver } },
    });
    const openapi = result.report.adapters.find((adapter) => adapter.adapter === "openapi");
    expect(openapi?.status).toBe("failed");
    expect(result.capabilities.some((item) => item.id === "api_listitems")).toBe(false);
  });
});
