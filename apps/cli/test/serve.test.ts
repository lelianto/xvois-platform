import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildAgentBundle, makeCapability } from "@xvois/compiler";
import { buildOawArtifacts } from "@xvois/protocol-adapters";
import { verifyCapability } from "@xvois/trust";
import { startRuntimeServer } from "../src/serve.js";

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
  const address = server.address();
  return typeof address === "object" && address ? address.port : 0;
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolveClose, rejectClose) => {
    server.close((error) => (error ? rejectClose(error) : resolveClose()));
  });
}

function makeQueryCapability(url: string) {
  return makeCapability(
    {
      id: "api_list_public",
      name: "List public items",
      description: "GET /public from the site OpenAPI description.",
      inputSchema: {
        type: "object",
        properties: {
          before: { type: "string", description: "Pagination cursor." },
          limit: { type: "integer", description: "Page size." },
        },
        required: [],
        additionalProperties: false,
      },
      outputSchema: { type: "object" },
      invocation: { kind: "api_read", url, method: "GET" },
      preconditions: ["The API endpoint is public and reachable."],
      permissions: [{ scope: "site:read", reason: "Reads public data from the documented API.", requiresApproval: false }],
      riskLevel: "low",
      evidence: [
        { type: "source", url: `${url}/openapi.json`, note: "OpenAPI operation listPublic.", observedAt: "2026-01-01T00:00:00.000Z" },
      ],
      source: { adapter: "openapi", url: `${url}/openapi.json` },
      confidence: 0.8,
      execution: { adapter: "http-get", params: { url, method: "GET", access: "public" } },
      verification: { strategy: "api_probe", description: "Check that GET returns a 2xx response and a body." },
    },
    "2026-01-01T00:00:00.000Z",
  );
}

async function setupRuntime(options: Parameters<typeof startRuntimeServer>[1] = {}) {
  const bundle = buildAgentBundle({
    site: { url: "https://tours.example/", title: "Harbor Tours" },
    capabilities: [],
    publishable: () => false,
  });
  const files = buildOawArtifacts(bundle).files;
  const directory = await mkdtemp(join(tmpdir(), "xvois-serve-fixture-"));
  for (const [relative, content] of Object.entries(files)) {
    const filePath = join(directory, relative);
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, content, "utf8");
  }
  const runtime = await startRuntimeServer(directory, { port: 0, ...options }).catch(async (error: unknown) => {
    await rm(directory, { recursive: true, force: true });
    throw error;
  });
  return {
    runtime,
    cleanup: async () => {
      await runtime.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

describe("runtime server api_read query arguments", () => {
  it("validates and forwards query arguments to the allowed API endpoint", async () => {
    const requests: string[] = [];
    const target = createServer((request, response) => {
      requests.push(request.url ?? "");
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ items: [] }));
    });
    const targetPort = await listen(target);
    const apiUrl = `http://127.0.0.1:${targetPort}/public`;
    const candidate = makeQueryCapability(apiUrl);
    const verified = await verifyCapability(
      candidate,
      async () => ({ passed: true, note: "API probe passed.", url: apiUrl }),
      "2026-01-01T00:00:00.000Z",
    );
    const bundle = buildAgentBundle({
      site: { url: `http://127.0.0.1:${targetPort}/`, title: "Local API" },
      capabilities: [verified.capability],
      publishable: (capability) => capability.status === "verified",
    });
    const files = buildOawArtifacts(bundle).files;
    const directory = await mkdtemp(join(tmpdir(), "xvois-serve-test-"));
    for (const [relative, content] of Object.entries(files)) {
      const filePath = join(directory, relative);
      await mkdir(dirname(filePath), { recursive: true });
      await writeFile(filePath, content, "utf8");
    }

    const runtime = await startRuntimeServer(directory, { port: 0, allowLoopback: true, log: () => {} });
    try {
      const base = runtime.url.replace(/\/$/, "");

      const withJsonArgs = await fetch(
        `${base}/api/read?url=${encodeURIComponent(apiUrl)}&args=${encodeURIComponent(JSON.stringify({ limit: 2, before: "abc" }))}`,
      );
      expect(withJsonArgs.status).toBe(200);
      const jsonResult = (await withJsonArgs.json()) as { url: string; text: string };
      expect(jsonResult.url).toBe(`${apiUrl}?limit=2&before=abc`);
      expect(requests.at(-1)).toBe("/public?limit=2&before=abc");

      const withDirectParams = await fetch(`${base}/api/read?url=${encodeURIComponent(apiUrl)}&limit=3`);
      expect(withDirectParams.status).toBe(200);
      expect((await withDirectParams.json()) as { url: string }).toMatchObject({ url: `${apiUrl}?limit=3` });

      const withUrlQuery = await fetch(`${base}/api/read?url=${encodeURIComponent(`${apiUrl}?limit=4&before=xyz`)}`);
      expect(withUrlQuery.status).toBe(200);
      expect(requests.at(-1)).toBe("/public?limit=4&before=xyz");

      const invalidInteger = await fetch(
        `${base}/api/read?url=${encodeURIComponent(apiUrl)}&args=${encodeURIComponent(JSON.stringify({ limit: 1.5 }))}`,
      );
      expect(invalidInteger.status).toBe(400);
      expect(((await invalidInteger.json()) as { error: string }).error).toBe("INVALID_ARGUMENTS");

      const unknownArg = await fetch(`${base}/api/read?url=${encodeURIComponent(apiUrl)}&limit=2&extra=1`);
      expect(unknownArg.status).toBe(400);
      expect(((await unknownArg.json()) as { error: string }).error).toBe("INVALID_ARGUMENTS");

      const disallowed = await fetch(`${base}/api/read?url=${encodeURIComponent(`http://127.0.0.1:${targetPort}/other`)}`);
      expect(disallowed.status).toBe(403);
      expect(((await disallowed.json()) as { error: string }).error).toBe("URL_NOT_ALLOWED");
    } finally {
      await runtime.close();
      await close(target);
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("runtime server hardening", () => {
  it("rate limits repeated requests", async () => {
    const fixture = await setupRuntime({ rateLimit: { maxRequests: 2, windowMs: 60_000 }, log: () => {} });
    try {
      expect((await fetch(fixture.runtime.url)).status).toBe(200);
      expect((await fetch(fixture.runtime.url)).status).toBe(200);
      const limited = await fetch(fixture.runtime.url);
      expect(limited.status).toBe(429);
      expect(limited.headers.get("retry-after")).toBeTruthy();
      expect(((await limited.json()) as { error: string }).error).toBe("RATE_LIMITED");
    } finally {
      await fixture.cleanup();
    }
  });

  it("rejects cross-origin API requests but allows public bundle CORS", async () => {
    const fixture = await setupRuntime({ log: () => {} });
    try {
      const base = fixture.runtime.url.replace(/\/$/, "");
      const forbidden = await fetch(`${base}/api/read?url=${encodeURIComponent("https://tours.example/api")}`, {
        headers: { origin: "https://evil.example" },
      });
      expect(forbidden.status).toBe(403);
      expect(((await forbidden.json()) as { error: string }).error).toBe("FORBIDDEN_ORIGIN");

      const sameOrigin = await fetch(`${base}/api/read?url=${encodeURIComponent("https://tours.example/api")}`, {
        headers: { origin: new URL(fixture.runtime.url).origin },
      });
      expect(((await sameOrigin.json()) as { error?: string }).error).not.toBe("FORBIDDEN_ORIGIN");

      const bundleFile = await fetch(`${base}/bundle/capabilities.json`, {
        headers: { origin: "https://partner.example" },
      });
      expect(bundleFile.status).toBe(200);
      expect(bundleFile.headers.get("access-control-allow-origin")).toBe("*");

      const preflight = await fetch(`${base}/bundle/capabilities.json`, { method: "OPTIONS" });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
      expect(preflight.headers.get("access-control-allow-methods")).toContain("GET");
    } finally {
      await fixture.cleanup();
    }
  });

  it("serves public agent files at the site root with CORS and preflight", async () => {
    const fixture = await setupRuntime({ log: () => {} });
    try {
      const base = fixture.runtime.url.replace(/\/$/, "");
      for (const path of ["/agent-manifest.json", "/links.json", "/tours_example.network.json"]) {
        const response = await fetch(`${base}${path}`, { headers: { origin: "https://partner.example" } });
        expect(response.status, path).toBe(200);
        expect(response.headers.get("access-control-allow-origin"), path).toBe("*");
        expect(response.headers.get("content-type"), path).toContain("application/json");
        expect(response.headers.get("cache-control"), path).toContain("no-store");
        expect(await response.json()).toBeTypeOf("object");

        const preflight = await fetch(`${base}${path}`, { method: "OPTIONS" });
        expect(preflight.status, path).toBe(204);
        expect(preflight.headers.get("access-control-allow-origin"), path).toBe("*");
        expect(preflight.headers.get("access-control-allow-methods"), path).toContain("GET");
      }
    } finally {
      await fixture.cleanup();
    }
  });

  it("allows CORS preflight for the public offers endpoint", async () => {
    const fixture = await setupRuntime({ log: () => {} });
    try {
      const base = fixture.runtime.url.replace(/\/$/, "");
      const preflight = await fetch(`${base}/.well-known/xvois-offers.json`, { method: "OPTIONS" });
      expect(preflight.status).toBe(204);
      expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
      const cardPreflight = await fetch(`${base}/.well-known/agent-card.json`, { method: "OPTIONS" });
      expect(cardPreflight.status).toBe(204);
    } finally {
      await fixture.cleanup();
    }
  });

  it("adds request ids and emits structured request logs", async () => {
    const logs: Array<{ requestId: string; method: string; path: string; status: number; durationMs: number }> = [];
    const fixture = await setupRuntime({ log: (entry) => logs.push(entry) });
    try {
      const response = await fetch(fixture.runtime.url);
      expect(response.status).toBe(200);
      const requestId = response.headers.get("x-request-id");
      expect(requestId).toBeTruthy();
      expect(
        logs.some(
          (entry) =>
            entry.requestId === requestId && entry.method === "GET" && entry.path === "/" && entry.status === 200 && entry.durationMs >= 0,
        ),
      ).toBe(true);
    } finally {
      await fixture.cleanup();
    }
  });

  it("sends CSP and permissions-policy headers on the runtime page", async () => {
    const fixture = await setupRuntime({ log: () => {} });
    try {
      const response = await fetch(fixture.runtime.url);
      const csp = response.headers.get("content-security-policy") ?? "";
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("script-src 'self'");
      expect(csp).toContain("connect-src 'self' https://generativelanguage.googleapis.com https://api.deepseek.com");
      expect(csp).toContain("frame-ancestors");
      expect(response.headers.get("permissions-policy")).toContain("camera=()");
    } finally {
      await fixture.cleanup();
    }
  });

  it("requires an auth token for API routes when configured", async () => {
    const fixture = await setupRuntime({ authToken: "runtime-secret", log: () => {} });
    try {
      const base = fixture.runtime.url.replace(/\/$/, "");
      expect((await fetch(`${base}/`)).status).toBe(200);

      const unauthorized = await fetch(`${base}/api/read?url=${encodeURIComponent("https://tours.example/api")}`);
      expect(unauthorized.status).toBe(401);
      expect(((await unauthorized.json()) as { error: string }).error).toBe("UNAUTHORIZED");

      const authorized = await fetch(`${base}/api/read?url=${encodeURIComponent("https://tours.example/api")}`, {
        headers: { authorization: "Bearer runtime-secret" },
      });
      expect(((await authorized.json()) as { error?: string }).error).not.toBe("UNAUTHORIZED");
    } finally {
      await fixture.cleanup();
    }
  });

  it("refuses to bind a non-loopback host without an auth token", async () => {
    const bundle = buildAgentBundle({
      site: { url: "https://tours.example/", title: "Harbor Tours" },
      capabilities: [],
      publishable: () => false,
    });
    const files = buildOawArtifacts(bundle).files;
    const directory = await mkdtemp(join(tmpdir(), "xvois-serve-fixture-"));
    try {
      for (const [relative, content] of Object.entries(files)) {
        const filePath = join(directory, relative);
        await mkdir(dirname(filePath), { recursive: true });
        await writeFile(filePath, content, "utf8");
      }
      await expect(startRuntimeServer(directory, { port: 0, host: "0.0.0.0" })).rejects.toThrow(/auth token/i);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
