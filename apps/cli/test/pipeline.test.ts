import { describe, expect, it } from "vitest";
import type { FetchLike } from "@xvois/compiler";
import { compileSite } from "../src/pipeline.js";

const PAGES: Record<string, string> = {
  "https://hotel.example/": `<html><head><title>Harbor Hotel</title></head><body><h1>Harbor Hotel</h1>
    <p>Rooms with breakfast.</p><a href="/contact">Contact</a><a href="/login">Login</a>
    <form action="/book" method="post"><input name="name"></form></body></html>`,
  "https://hotel.example/contact": `<html><head><title>Contact</title></head><body><h1>Contact</h1><p>Email us any time.</p></body></html>`,
  "https://hotel.example/login": `<html><head><title>Login</title></head><body><form method="post"><input name="password" type="password"></form></body></html>`,
};

const publicResolver = async () => ["93.184.216.34"];

const fetchImpl: FetchLike = async (url) => ({
  url,
  status: PAGES[url] ? 200 : 404,
  headers: { get: () => "text/html" },
  text: async () => PAGES[url] ?? "",
});

describe("compileSite vertical slice", () => {
  it("crawls, discovers, verifies read capabilities, holds back writes and writes valid artifacts", async () => {
    const result = await compileSite("https://hotel.example/", {
      fetchImpl,
      resolver: publicResolver,
      maxPages: 3,
      maxDepth: 1,
      now: "2026-01-01T00:00:00.000Z",
    });
    expect(result.crawl.snapshots).toHaveLength(3);
    expect(result.artifactCheck).toEqual({ ok: true, issues: [] });

    const publishedIds = result.bundle.capabilities.map((capability) => capability.id).sort();
    expect(publishedIds).toEqual(["open_site_page", "read_contact", "read_site_overview"]);

    const heldBack = result.bundle.heldBack.map((capability) => capability.id);
    expect(heldBack.some((id) => id.startsWith("submit_form"))).toBe(true);
    for (const capability of result.bundle.capabilities) {
      expect(capability.status).toBe("verified");
      expect(capability.irVersion).toBe("0.3.0");
      expect(capability.evidence.some((evidence) => evidence.type === "test")).toBe(true);
    }
    const manifest = JSON.parse(result.artifacts["agent-manifest.json"] ?? "{}");
    expect(manifest.xvois.schemaVersion).toBe("0.2.0");
    expect(manifest.xvois.capabilities.map((capability: { id: string }) => capability.id).sort()).toEqual(publishedIds);
    expect(manifest.xvois.capabilities[0].source).toBe("html");
    expect(JSON.parse(result.artifacts["discovery.json"] ?? "{}").adapters.length).toBeGreaterThan(0);
  });

  it("builds deterministic artifacts for the same input and timestamp", async () => {
    const options = { fetchImpl, resolver: publicResolver, maxPages: 3, maxDepth: 1, now: "2026-01-01T00:00:00.000Z" };
    const first = await compileSite("https://hotel.example/", options);
    const second = await compileSite("https://hotel.example/", options);
    expect(second.artifacts).toEqual(first.artifacts);
  });

  it("publishes one public api_read operation and holds back restricted ones", async () => {
    const routes: Record<string, { type: string; body: string; status?: number }> = {
      "https://hotel.example/": { type: "text/html", body: PAGES["https://hotel.example/"] ?? "" },
      "https://hotel.example/openapi.json": {
        type: "application/json",
        body: JSON.stringify({
          openapi: "3.1.0",
          servers: [{ url: "https://hotel.example" }],
          paths: {
            "/health": { get: { operationId: "getHealth", summary: "Liveness probe", security: [], responses: {} } },
            "/ready": { get: { operationId: "getReady", summary: "Readiness probe", security: [], responses: {} } },
            "/private": { get: { operationId: "getPrivate", summary: "Private data", security: [{ ApiKey: [] }], responses: {} } },
          },
        }),
      },
      "https://hotel.example/health": { type: "application/json", body: '{"status":"ok"}' },
      "https://hotel.example/ready": { type: "application/json", body: '{"status":"ready"}' },
    };
    const apiFetch: FetchLike = async (url) => {
      const route = routes[url];
      return {
        url,
        status: route?.status ?? (route ? 200 : 404),
        headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? (route?.type ?? "text/html") : null) },
        text: async () => route?.body ?? "not found",
      };
    };
    const result = await compileSite("https://hotel.example/", {
      fetchImpl: apiFetch,
      resolver: publicResolver,
      maxPages: 1,
      maxDepth: 0,
      now: "2026-01-01T00:00:00.000Z",
    });
    const published = result.bundle.capabilities.map((capability) => capability.id);
    expect(published).toContain("api_gethealth");
    expect(published.filter((id) => id.startsWith("api_"))).toEqual(["api_gethealth"]);
    expect(result.bundle.heldBack.some((capability) => capability.id === "api_getready" && capability.status === "needs_review")).toBe(
      true,
    );
    expect(result.bundle.heldBack.some((capability) => capability.id === "api_getprivate" && capability.status === "needs_review")).toBe(
      true,
    );
    const health = result.bundle.capabilities.find((capability) => capability.id === "api_gethealth");
    expect(health?.status).toBe("verified");
    expect(health?.evidence.some((evidence) => evidence.type === "test" && evidence.note.includes("HTTP 200"))).toBe(true);
  });

  it("selects the most useful public API operation and probes required query arguments", async () => {
    const routes: Record<string, { type: string; body: string; status?: number }> = {
      "https://hotel.example/": { type: "text/html", body: PAGES["https://hotel.example/"] ?? "" },
      "https://hotel.example/openapi.json": {
        type: "application/json",
        body: JSON.stringify({
          openapi: "3.1.0",
          servers: [{ url: "https://hotel.example" }],
          paths: {
            "/health": { get: { operationId: "getHealth", summary: "Liveness probe", security: [], responses: {} } },
            "/v1/items": {
              get: {
                operationId: "listItems",
                summary: "List items",
                security: [],
                parameters: [{ name: "limit", in: "query", required: true, schema: { type: "integer", minimum: 1 } }],
                responses: { "200": { description: "Items" } },
              },
            },
          },
        }),
      },
      "https://hotel.example/health": { type: "application/json", body: '{"status":"ok"}' },
      "https://hotel.example/v1/items": { type: "application/json", status: 400, body: '{"error":"limit required"}' },
      "https://hotel.example/v1/items?limit=1": { type: "application/json", body: '{"items":[]}' },
    };
    const apiFetch: FetchLike = async (url) => {
      const route = routes[url];
      return {
        url,
        status: route?.status ?? (route ? 200 : 404),
        headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? (route?.type ?? "text/html") : null) },
        text: async () => route?.body ?? "not found",
      };
    };
    const preferred = await compileSite("https://hotel.example/", {
      fetchImpl: apiFetch,
      resolver: publicResolver,
      maxPages: 1,
      maxDepth: 0,
      now: "2026-01-01T00:00:00.000Z",
    });
    expect(preferred.bundle.capabilities.map((capability) => capability.id)).toContain("api_listitems");
    expect(preferred.bundle.capabilities.some((capability) => capability.id === "api_gethealth")).toBe(false);
    expect(preferred.bundle.heldBack.some((capability) => capability.id === "api_gethealth")).toBe(true);
    const items = preferred.bundle.capabilities.find((capability) => capability.id === "api_listitems");
    expect(items?.evidence.some((evidence) => evidence.type === "test" && evidence.note.includes("limit=1"))).toBe(true);

    const explicitlySelected = await compileSite("https://hotel.example/", {
      fetchImpl: apiFetch,
      resolver: publicResolver,
      maxPages: 1,
      maxDepth: 0,
      now: "2026-01-01T00:00:00.000Z",
      apiOperationId: "getHealth",
    });
    expect(explicitlySelected.bundle.capabilities.map((capability) => capability.id)).toContain("api_gethealth");
    expect(explicitlySelected.bundle.capabilities.some((capability) => capability.id === "api_listitems")).toBe(false);
  });

  it("fails clearly when the site cannot be fetched", async () => {
    const missing: FetchLike = async (url) => ({ url, status: 404, headers: { get: () => "text/html" }, text: async () => "" });
    await expect(compileSite("https://hotel.example/", { fetchImpl: missing, resolver: publicResolver })).rejects.toMatchObject({
      code: "FETCH_FAILED",
    });
  });
});
