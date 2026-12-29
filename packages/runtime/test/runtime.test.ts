import { describe, expect, it } from "vitest";
import type { AiProvider, StructuredRequest } from "@xvois/ai";
import { buildAgentBundle, discoverCapabilities, extractPage, makeCapability } from "@xvois/compiler";
import { buildOawArtifacts } from "@xvois/protocol-adapters";
import { verifyCapability } from "@xvois/trust";
import { XvoisError } from "@xvois/shared";
import { invokeCapability, loadBundleFromFiles } from "../src/index.js";

const HTML = `<html><head><title>Harbor Hotel</title></head><body><h1>Harbor Hotel</h1><p>Rooms from 80 USD with breakfast.</p>
<a href="/rooms">Rooms</a><form action="/book" method="post"><input name="name"></form></body></html>`;

async function makeBundle() {
  const candidates = discoverCapabilities([extractPage(HTML, "https://hotel.example/")], "2026-01-01T00:00:00.000Z").capabilities;
  const verified = [];
  for (const candidate of candidates) {
    const outcome = await verifyCapability(
      candidate,
      async (capability) => {
        if (capability.invocation.kind === "read_page")
          return { passed: true, note: "Page text read.", url: capability.invocation.pageUrl };
        if (capability.invocation.kind === "navigate") return { passed: true, note: "Paths observed.", url: capability.invocation.pageUrl };
        return { passed: false, note: "Form stays held back." };
      },
      "2026-01-01T00:00:00.000Z",
    );
    verified.push(outcome.capability);
  }
  const bundle = buildAgentBundle({
    site: { url: "https://hotel.example/", title: "Harbor Hotel" },
    capabilities: verified,
    publishable: (capability) => capability.status === "verified",
  });
  const files = buildOawArtifacts(bundle).files;
  return loadBundleFromFiles(files);
}

async function makeApiBundle() {
  const candidate = makeCapability(
    {
      id: "api_gethealth",
      name: "Liveness probe",
      description: "GET /health from the site OpenAPI description.",
      inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
      outputSchema: { type: "object" },
      invocation: { kind: "api_read", url: "https://hotel.example/health", method: "GET" },
      preconditions: ["The API endpoint is public and reachable."],
      permissions: [{ scope: "site:read", reason: "Reads public data from the documented API.", requiresApproval: false }],
      riskLevel: "low",
      evidence: [
        {
          type: "source",
          url: "https://hotel.example/openapi.json",
          note: "OpenAPI operation getHealth.",
          observedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      source: { adapter: "openapi", url: "https://hotel.example/openapi.json" },
      confidence: 0.8,
      execution: { adapter: "http-get", params: { url: "https://hotel.example/health", method: "GET", access: "public" } },
      verification: { strategy: "api_probe", description: "Check that GET returns a 2xx response and a body." },
    },
    "2026-01-01T00:00:00.000Z",
  );
  const outcome = await verifyCapability(
    candidate,
    async (capability) => ({
      passed: true,
      note: "API probe passed.",
      url: capability.invocation.kind === "api_read" ? capability.invocation.url : undefined,
    }),
    "2026-01-01T00:00:00.000Z",
  );
  const bundle = buildAgentBundle({
    site: { url: "https://hotel.example/", title: "Harbor Hotel" },
    capabilities: [outcome.capability],
    publishable: (capability) => capability.status === "verified",
  });
  return loadBundleFromFiles(buildOawArtifacts(bundle).files);
}

async function makeApiQueryBundle() {
  const candidate = makeCapability(
    {
      id: "api_list_rooms",
      name: "List rooms",
      description: "GET /rooms from the site OpenAPI description.",
      inputSchema: {
        type: "object",
        properties: {
          guests: { type: "integer", description: "Minimum guest count." },
          area: { type: "string", description: "Room area." },
        },
        required: [],
        additionalProperties: false,
      },
      outputSchema: { type: "object" },
      invocation: { kind: "api_read", url: "https://hotel.example/rooms", method: "GET" },
      preconditions: ["The API endpoint is public and reachable."],
      permissions: [{ scope: "site:read", reason: "Reads public data from the documented API.", requiresApproval: false }],
      riskLevel: "low",
      evidence: [
        {
          type: "source",
          url: "https://hotel.example/openapi.json",
          note: "OpenAPI operation listRooms.",
          observedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
      source: { adapter: "openapi", url: "https://hotel.example/openapi.json" },
      confidence: 0.8,
      execution: { adapter: "http-get", params: { url: "https://hotel.example/rooms", method: "GET", access: "public" } },
      verification: { strategy: "api_probe", description: "Check that GET returns a 2xx response and a body." },
    },
    "2026-01-01T00:00:00.000Z",
  );
  const outcome = await verifyCapability(
    candidate,
    async (capability) => ({
      passed: true,
      note: "API probe passed.",
      url: capability.invocation.kind === "api_read" ? capability.invocation.url : undefined,
    }),
    "2026-01-01T00:00:00.000Z",
  );
  const bundle = buildAgentBundle({
    site: { url: "https://hotel.example/", title: "Harbor Hotel" },
    capabilities: [outcome.capability],
    publishable: (capability) => capability.status === "verified",
  });
  return loadBundleFromFiles(buildOawArtifacts(bundle).files);
}

function mockProvider(overrides?: { data?: unknown; error?: Error; onRequest?: (request: StructuredRequest) => void }): AiProvider {
  return {
    name: "mock",
    model: "mock-model",
    async generateStructured(request, schema) {
      overrides?.onRequest?.(request);
      if (overrides?.error) throw overrides.error;
      const data = overrides?.data ?? {
        answer: "Rooms from 80 USD with breakfast.",
        quote: "Rooms from 80 USD with breakfast.",
        sourceUrl: "https://hotel.example/",
      };
      return { data: schema.parse(data), usage: { inputTokens: 100, outputTokens: 20 }, model: "mock-model" };
    },
  };
}

const pageLoader = async (url: string) => ({ url, title: "Harbor Hotel", text: "Harbor Hotel. Rooms from 80 USD with breakfast." });

describe("bundle loader", () => {
  it("loads published capabilities and reports invalid entries", async () => {
    const bundle = await makeBundle();
    const ids = bundle.capabilities.map((capability) => capability.id).sort();
    expect(ids).toEqual(["open_site_page", "read_site_overview"]);
    expect(bundle.heldBack.some((capability) => capability.id.startsWith("submit_form"))).toBe(true);
    expect(bundle.issues).toEqual([]);
  });

  it("rejects a missing manifest", () => {
    expect(() => loadBundleFromFiles({})).toThrow(XvoisError);
    expect(() => loadBundleFromFiles({ "agent-manifest.json": "{}", "capabilities.json": '{"published":[],"heldBack":[]}' })).toThrow(
      XvoisError,
    );
  });
});

describe("invokeCapability", () => {
  it("runs a verified read capability and verifies the answer", async () => {
    const bundle = await makeBundle();
    let prompt = "";
    const outcome = await invokeCapability({
      bundle,
      capabilityId: "read_site_overview",
      args: { topic: "room price" },
      grantedScopes: ["site:read"],
      provider: mockProvider({
        onRequest: (request) => {
          prompt = request.prompt;
        },
      }),
      loadPage: pageLoader,
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.answer).toContain("80 USD");
    expect(outcome.sourceUrl).toBe("https://hotel.example/");
    expect(outcome.usage).toEqual({ inputTokens: 100, outputTokens: 20 });
    expect(outcome.model).toBe("mock-model");
    expect(outcome.events.map((event) => event.type)).toEqual([
      "request_received",
      "capability_selected",
      "arguments_validated",
      "permission_checked",
      "page_loaded",
      "model_called",
      "completed",
    ]);
    expect(prompt).toContain("untrusted data");
    expect(prompt).toContain("room price");
  });

  it("rejects invalid arguments before loading the page or calling the model", async () => {
    const bundle = await makeBundle();
    let pageLoaded = false;
    let modelCalled = false;
    const outcome = await invokeCapability({
      bundle,
      capabilityId: "read_site_overview",
      args: {},
      grantedScopes: ["site:read"],
      provider: mockProvider({
        onRequest: () => {
          modelCalled = true;
        },
      }),
      loadPage: async (url) => {
        pageLoaded = true;
        return pageLoader(url);
      },
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.error?.code).toBe("INVALID_ARGUMENTS");
    expect(pageLoaded).toBe(false);
    expect(modelCalled).toBe(false);
    expect(outcome.events.at(-1)?.type).toBe("failed");
  });

  it("rejects an unauthorized invocation when the scope is missing", async () => {
    const bundle = await makeBundle();
    let pageLoaded = false;
    const outcome = await invokeCapability({
      bundle,
      capabilityId: "read_site_overview",
      args: { topic: "price" },
      grantedScopes: [],
      provider: mockProvider(),
      loadPage: async (url) => {
        pageLoaded = true;
        return pageLoader(url);
      },
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.error?.code).toBe("ACTION_DENIED");
    expect(outcome.error?.message).toContain("site:read");
    expect(pageLoaded).toBe(false);
  });

  it("distinguishes unknown and held-back capabilities", async () => {
    const bundle = await makeBundle();
    const heldId = bundle.heldBack[0]?.id ?? "submit_form_missing";
    const held = await invokeCapability({
      bundle,
      capabilityId: heldId,
      args: { name: "Ada" },
      grantedScopes: ["site:write"],
      userConfirmed: true,
      provider: mockProvider(),
      loadPage: pageLoader,
    });
    expect(held.ok).toBe(false);
    expect(held.error?.code).toBe("CAPABILITY_NOT_FOUND");
    expect(held.error?.message).toContain("held back");

    const unknown = await invokeCapability({
      bundle,
      capabilityId: "not_a_capability",
      args: {},
      grantedScopes: ["site:read"],
      provider: mockProvider(),
      loadPage: pageLoader,
    });
    expect(unknown.ok).toBe(false);
    expect(unknown.error?.code).toBe("CAPABILITY_NOT_FOUND");
  });

  it("rejects capability kinds that the runtime cannot execute yet", async () => {
    const bundle = await makeBundle();
    const outcome = await invokeCapability({
      bundle,
      capabilityId: "open_site_page",
      args: { path: "/rooms" },
      grantedScopes: ["site:read"],
      provider: mockProvider(),
      loadPage: pageLoader,
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.error?.code).toBe("UNSUPPORTED_CAPABILITY");
  });

  it("runs a verified api_read capability without a model call", async () => {
    const bundle = await makeApiBundle();
    let pageLoaded = false;
    const outcome = await invokeCapability({
      bundle,
      capabilityId: "api_gethealth",
      args: {},
      grantedScopes: ["site:read"],
      loadPage: async (url) => {
        pageLoaded = true;
        return pageLoader(url);
      },
      loadApi: async (url) => ({ url, status: 200, contentType: "application/json", text: '{"status":"ok"}' }),
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.answer).toBe('{"status":"ok"}');
    expect(outcome.sourceUrl).toBe("https://hotel.example/health");
    expect(pageLoaded).toBe(false);
    expect(outcome.events.map((event) => event.type)).toEqual([
      "request_received",
      "capability_selected",
      "arguments_validated",
      "permission_checked",
      "api_called",
      "completed",
    ]);
  });

  it("appends validated query arguments to an api_read URL", async () => {
    const bundle = await makeApiQueryBundle();
    let requestedUrl = "";
    const outcome = await invokeCapability({
      bundle,
      capabilityId: "api_list_rooms",
      args: { guests: 2, area: "harbor" },
      grantedScopes: ["site:read"],
      loadApi: async (url) => {
        requestedUrl = url;
        return { url, status: 200, contentType: "application/json", text: '{"rooms":[]}' };
      },
    });
    expect(outcome.ok).toBe(true);
    expect(requestedUrl).toBe("https://hotel.example/rooms?guests=2&area=harbor");
    expect(outcome.sourceUrl).toBe(requestedUrl);
    expect(outcome.events.find((event) => event.type === "api_called")?.detail).toContain("guests=2");

    const invalid = await invokeCapability({
      bundle,
      capabilityId: "api_list_rooms",
      args: { guests: 1.5 },
      grantedScopes: ["site:read"],
      loadApi: async (url) => ({ url, status: 200, contentType: "application/json", text: "{}" }),
    });
    expect(invalid.ok).toBe(false);
    expect(invalid.error?.code).toBe("INVALID_ARGUMENTS");
  });

  it("rejects an api_read capability when the API call fails or is empty", async () => {
    const bundle = await makeApiBundle();
    const failing = await invokeCapability({
      bundle,
      capabilityId: "api_gethealth",
      args: {},
      grantedScopes: ["site:read"],
      loadApi: async () => {
        throw new XvoisError("FETCH_FAILED", "HTTP 500");
      },
    });
    expect(failing.ok).toBe(false);
    expect(failing.error?.code).toBe("API_LOAD_FAILED");

    const empty = await invokeCapability({
      bundle,
      capabilityId: "api_gethealth",
      args: {},
      grantedScopes: ["site:read"],
      loadApi: async (url) => ({ url, status: 200, contentType: "application/json", text: "  " }),
    });
    expect(empty.ok).toBe(false);
    expect(empty.error?.code).toBe("API_LOAD_FAILED");
  });

  it("reports provider failure as a distinct error", async () => {
    const bundle = await makeBundle();
    const outcome = await invokeCapability({
      bundle,
      capabilityId: "read_site_overview",
      args: { topic: "price" },
      grantedScopes: ["site:read"],
      provider: mockProvider({ error: new XvoisError("AI_PROVIDER_ERROR", "Gemini returned non-JSON output.") }),
      loadPage: pageLoader,
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.error?.code).toBe("AI_PROVIDER_ERROR");
    expect(outcome.events.at(-1)?.type).toBe("failed");
  });

  it("rejects an answer whose source does not match the loaded page", async () => {
    const bundle = await makeBundle();
    const outcome = await invokeCapability({
      bundle,
      capabilityId: "read_site_overview",
      args: { topic: "price" },
      grantedScopes: ["site:read"],
      provider: mockProvider({
        data: {
          answer: "80 USD",
          quote: "Rooms from 80 USD with breakfast.",
          sourceUrl: "https://other.example/",
        },
      }),
      loadPage: pageLoader,
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.error?.code).toBe("OUTCOME_UNVERIFIED");
  });

  it("rejects an answer whose supporting quote is not in the loaded page", async () => {
    const bundle = await makeBundle();
    const outcome = await invokeCapability({
      bundle,
      capabilityId: "read_site_overview",
      args: { topic: "price" },
      grantedScopes: ["site:read"],
      provider: mockProvider({
        data: {
          answer: "Rooms are free.",
          quote: "Rooms are free every night.",
          sourceUrl: "https://hotel.example/",
        },
      }),
      loadPage: pageLoader,
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.error?.code).toBe("OUTCOME_UNVERIFIED");
    expect(outcome.error?.message).toMatch(/quote/i);
  });

  it("passes an abort signal to loaders and stops when cancelled", async () => {
    const bundle = await makeApiBundle();
    const controller = new AbortController();
    let capturedSignal: AbortSignal | undefined;
    let started: (() => void) | undefined;
    const startedPromise = new Promise<void>((resolveStarted) => {
      started = resolveStarted;
    });
    const outcomePromise = invokeCapability({
      bundle,
      capabilityId: "api_gethealth",
      args: {},
      grantedScopes: ["site:read"],
      signal: controller.signal,
      loadApi: (_url, context) =>
        new Promise((_resolve, reject) => {
          capturedSignal = context?.signal;
          started?.();
          context?.signal?.addEventListener("abort", () => reject(new XvoisError("REQUEST_CANCELLED", "Cancelled.")), { once: true });
        }),
    });
    await startedPromise;
    expect(capturedSignal).toBe(controller.signal);
    controller.abort();
    const outcome = await outcomePromise;
    expect(outcome.ok).toBe(false);
    expect(outcome.error?.code).toBe("REQUEST_CANCELLED");
  });

  it("rejects an invocation immediately when the signal is already aborted", async () => {
    const bundle = await makeBundle();
    const controller = new AbortController();
    controller.abort();
    let pageLoaded = false;
    let modelCalled = false;
    const outcome = await invokeCapability({
      bundle,
      capabilityId: "read_site_overview",
      args: { topic: "price" },
      grantedScopes: ["site:read"],
      signal: controller.signal,
      provider: mockProvider({
        onRequest: () => {
          modelCalled = true;
        },
      }),
      loadPage: async (url) => {
        pageLoaded = true;
        return pageLoader(url);
      },
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.error?.code).toBe("REQUEST_CANCELLED");
    expect(pageLoaded).toBe(false);
    expect(modelCalled).toBe(false);
  });

  it("passes the abort signal to the model provider", async () => {
    const bundle = await makeBundle();
    const controller = new AbortController();
    let requestSignal: AbortSignal | undefined;
    const outcome = await invokeCapability({
      bundle,
      capabilityId: "read_site_overview",
      args: { topic: "price" },
      grantedScopes: ["site:read"],
      signal: controller.signal,
      provider: {
        name: "mock",
        model: "mock-model",
        async generateStructured(request, schema) {
          requestSignal = request.signal;
          return {
            data: schema.parse({
              answer: "Rooms from 80 USD with breakfast.",
              quote: "Rooms from 80 USD with breakfast.",
              sourceUrl: "https://hotel.example/",
            }),
            usage: { inputTokens: 1, outputTokens: 1 },
            model: "mock-model",
          };
        },
      },
      loadPage: pageLoader,
    });
    expect(outcome.ok).toBe(true);
    expect(requestSignal).toBe(controller.signal);
  });

  it("runs onAuthorized only after argument and permission checks pass", async () => {
    const bundle = await makeBundle();
    let authorized = false;
    let pageLoaded = false;
    const outcome = await invokeCapability({
      bundle,
      capabilityId: "read_site_overview",
      args: { topic: "price" },
      grantedScopes: ["site:read"],
      provider: mockProvider(),
      onAuthorized: () => {
        expect(pageLoaded).toBe(false);
        authorized = true;
      },
      loadPage: async (url) => {
        pageLoaded = true;
        return pageLoader(url);
      },
    });
    expect(outcome.ok).toBe(true);
    expect(authorized).toBe(true);

    let invalidAuthorized = false;
    await invokeCapability({
      bundle,
      capabilityId: "read_site_overview",
      args: {},
      grantedScopes: ["site:read"],
      provider: mockProvider(),
      onAuthorized: () => {
        invalidAuthorized = true;
      },
      loadPage: pageLoader,
    });
    expect(invalidAuthorized).toBe(false);

    let deniedAuthorized = false;
    await invokeCapability({
      bundle,
      capabilityId: "read_site_overview",
      args: { topic: "price" },
      grantedScopes: [],
      provider: mockProvider(),
      onAuthorized: () => {
        deniedAuthorized = true;
      },
      loadPage: pageLoader,
    });
    expect(deniedAuthorized).toBe(false);
  });

  it("fails with the onAuthorized hook error code and loads nothing", async () => {
    const bundle = await makeBundle();
    let pageLoaded = false;
    let modelCalled = false;
    const outcome = await invokeCapability({
      bundle,
      capabilityId: "read_site_overview",
      args: { topic: "price" },
      grantedScopes: ["site:read"],
      provider: mockProvider({
        onRequest: () => {
          modelCalled = true;
        },
      }),
      onAuthorized: () => {
        throw new XvoisError("RATE_LIMITED", 'Too many calls to "read_site_overview". Retry in 60s.');
      },
      loadPage: async (url) => {
        pageLoaded = true;
        return pageLoader(url);
      },
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.error?.code).toBe("RATE_LIMITED");
    expect(pageLoaded).toBe(false);
    expect(modelCalled).toBe(false);
  });

  it("rejects a page load failure", async () => {
    const bundle = await makeBundle();
    const outcome = await invokeCapability({
      bundle,
      capabilityId: "read_site_overview",
      args: { topic: "price" },
      grantedScopes: ["site:read"],
      provider: mockProvider(),
      loadPage: async () => {
        throw new XvoisError("PAGE_LOAD_FAILED", "HTTP 500");
      },
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.error?.code).toBe("PAGE_LOAD_FAILED");
  });
});
