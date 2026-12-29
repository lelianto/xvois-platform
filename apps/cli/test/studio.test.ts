import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { FetchLike } from "@xvois/compiler";
import { startStudioServer } from "../src/studio.js";

const HOME_HTML = `<!doctype html><html><head><title>Harbor Hotel</title></head><body><h1>Harbor Hotel</h1><p>Rooms from 80 USD.</p></body></html>`;

const ROUTES: Record<string, { type: string; body: string; status?: number }> = {
  "https://hotel.example/": { type: "text/html", body: HOME_HTML },
  "https://hotel.example/openapi.json": {
    type: "application/json",
    body: JSON.stringify({
      openapi: "3.1.0",
      servers: [{ url: "https://hotel.example" }],
      paths: {
        "/public/items": {
          get: {
            operationId: "listPublicItems",
            summary: "List public items",
            security: [],
            parameters: [{ name: "limit", in: "query", schema: { type: "integer" } }],
            responses: {},
          },
        },
      },
    }),
  },
  "https://hotel.example/public/items": { type: "application/json", body: '{"items":[]}' },
};

const fetchImpl: FetchLike = async (url) => {
  const route = ROUTES[url];
  return {
    url,
    status: route?.status ?? (route ? 200 : 404),
    headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? (route?.type ?? "text/html") : null) },
    text: async () => route?.body ?? "not found",
  };
};

const publicResolver = async () => ["93.184.216.34"];

describe("XVOIS Studio", () => {
  it("serves the UI, compiles a website, and exposes the generated runtime", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "xvois-studio-test-"));
    const studio = await startStudioServer({
      port: 0,
      dataDir,
      fetchImpl,
      resolver: publicResolver,
      maxPages: 1,
      maxDepth: 0,
      now: () => "2026-01-01T00:00:00.000Z",
      authToken: "studio-secret",
      log: () => {},
    });
    try {
      const base = studio.url.replace(/\/$/, "");
      const authHeaders = { authorization: "Bearer studio-secret" };
      const page = await fetch(`${base}/`);
      expect(page.status).toBe(200);
      expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
      expect(page.headers.get("permissions-policy")).toContain("camera=()");
      expect(await page.text()).toContain("XVOIS Studio");
      const script = await fetch(`${base}/studio.js`);
      expect(script.status).toBe(200);
      expect(await script.text()).toContain("/api/compile");

      const unauthorized = await fetch(`${base}/api/compile`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: "https://hotel.example/" }),
      });
      expect(unauthorized.status).toBe(401);
      expect(((await unauthorized.json()) as { error: string }).error).toBe("UNAUTHORIZED");

      const missingUrl = await fetch(`${base}/api/compile`, {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders },
        body: JSON.stringify({}),
      });
      expect(missingUrl.status).toBe(400);
      expect(((await missingUrl.json()) as { error: string }).error).toBe("INVALID_ARGUMENTS");

      const invalidJson = await fetch(`${base}/api/compile`, {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders },
        body: "{not json",
      });
      expect(invalidJson.status).toBe(400);
      expect(((await invalidJson.json()) as { error: string }).error).toBe("INVALID_JSON");

      const forbiddenOrigin = await fetch(`${base}/api/compile`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://evil.example", ...authHeaders },
        body: JSON.stringify({ url: "https://hotel.example/" }),
      });
      expect(forbiddenOrigin.status).toBe(403);
      expect(((await forbiddenOrigin.json()) as { error: string }).error).toBe("FORBIDDEN_ORIGIN");

      const compiledResponse = await fetch(`${base}/api/compile`, {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders },
        body: JSON.stringify({ url: "https://hotel.example/" }),
      });
      expect(compiledResponse.status).toBe(200);
      const compiled = (await compiledResponse.json()) as {
        bundleId: string;
        runtimeUrl: string;
        stats: { published: number; artifactCheck: { ok: boolean } };
        published: Array<{ id: string; kind: string; queryParameters: string[] }>;
      };
      expect(compiled.bundleId).toMatch(/^hotel_example_[0-9a-f]{10}$/);
      expect(compiled.stats.artifactCheck.ok).toBe(true);
      expect(compiled.stats.published).toBe(2);
      expect(compiled.published.map((capability) => capability.id)).toContain("api_listpublicitems");
      const apiCapability = compiled.published.find((capability) => capability.id === "api_listpublicitems");
      expect(apiCapability?.kind).toBe("api_read");
      expect(apiCapability?.queryParameters).toEqual(["limit"]);

      const runtimePage = await fetch(compiled.runtimeUrl);
      expect(runtimePage.status).toBe(200);
      expect(await runtimePage.text()).toContain("XVOIS Runtime");
      const snapshotResponse = await fetch(`${compiled.runtimeUrl}bundle/capabilities.json`);
      expect(snapshotResponse.status).toBe(200);
      const snapshot = (await snapshotResponse.json()) as { published: Array<{ id: string }> };
      expect(snapshot.published.map((capability) => capability.id)).toContain("api_listpublicitems");

      const blocked = await fetch(`${base}/api/compile`, {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders },
        body: JSON.stringify({ url: "http://127.0.0.1:8080/" }),
      });
      expect(blocked.status).toBe(400);
      expect(((await blocked.json()) as { error: string }).error).toBe("BLOCKED_URL");
    } finally {
      await studio.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it("rejects a second compile while one is already running", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "xvois-studio-queue-"));
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate;
    });
    let startedResolve: (() => void) | undefined;
    const started = new Promise<void>((resolveStarted) => {
      startedResolve = resolveStarted;
    });
    let shouldWait = true;
    const slowFetch: FetchLike = async (url) => {
      if (shouldWait) {
        shouldWait = false;
        startedResolve?.();
        await gate;
      }
      const route = ROUTES[url];
      return {
        url,
        status: route?.status ?? (route ? 200 : 404),
        headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? (route?.type ?? "text/html") : null) },
        text: async () => route?.body ?? "not found",
      };
    };
    const studio = await startStudioServer({
      port: 0,
      dataDir,
      fetchImpl: slowFetch,
      resolver: publicResolver,
      maxPages: 1,
      maxDepth: 0,
      now: () => "2026-01-01T00:00:00.000Z",
      log: () => {},
    });
    try {
      const base = studio.url.replace(/\/$/, "");
      const first = fetch(`${base}/api/compile`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: "https://hotel.example/" }),
      });
      await started;
      const second = await fetch(`${base}/api/compile`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: "https://hotel.example/" }),
      });
      expect(second.status).toBe(429);
      expect(((await second.json()) as { error: string }).error).toBe("COMPILE_BUSY");
      release?.();
      expect((await first).status).toBe(200);
    } finally {
      await studio.close();
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});
