import { describe, expect, it } from "vitest";
import {
  buildAgentBundle,
  discoverCapabilities,
  extractPage,
  makeCapability,
  TEXT_OUTPUT,
  type CapabilityDefinition,
} from "@xvois/compiler";
import {
  buildOawArtifacts,
  buildWebMcpManifest,
  buildWebMcpTools,
  createWebMcpRuntime,
  emitWebMcpScaffold,
  validateOawArtifacts,
  type WebMcpModelContext,
} from "../src/index.js";

const NOW = "2026-01-01T00:00:00.000Z";
const HTML = `<html><head><title>Tours</title></head><body><h1>Tours</h1><p>Daily tours at 10:00.</p>
<form action="/book" method="post"><input name="name"></form></body></html>`;

function apiCapability(): CapabilityDefinition {
  return makeCapability(
    {
      id: "api_list_tours",
      name: "List public tours",
      description: "GET /api/tours from the site OpenAPI description.",
      inputSchema: { type: "object", properties: { limit: { type: "integer" } }, required: [], additionalProperties: false },
      outputSchema: { type: "object" },
      invocation: { kind: "api_read", url: "https://tours.example/api/tours", method: "GET" },
      preconditions: [],
      permissions: [{ scope: "site:read", reason: "Reads public data.", requiresApproval: false }],
      riskLevel: "low",
      evidence: [{ type: "source", url: "https://tours.example/openapi.json", note: "Observed.", observedAt: NOW }],
      source: { adapter: "openapi", url: "https://tours.example/openapi.json" },
      confidence: 0.8,
      execution: { adapter: "http-get", params: { url: "https://tours.example/api/tours", method: "GET", access: "public" } },
      verification: { strategy: "api_probe", description: "Probe GET." },
    },
    NOW,
  );
}

function approvalGatedCapability(): CapabilityDefinition {
  return makeCapability(
    {
      id: "read_guestbook",
      name: "Read guestbook",
      description: "Read the guestbook.",
      inputSchema: { type: "object", properties: { topic: { type: "string" } }, required: ["topic"], additionalProperties: false },
      outputSchema: TEXT_OUTPUT,
      invocation: { kind: "read_page", pageUrl: "https://tours.example/guestbook" },
      preconditions: [],
      permissions: [{ scope: "site:read", reason: "Reads guestbook.", requiresApproval: true }],
      riskLevel: "low",
      evidence: [{ type: "page", url: "https://tours.example/guestbook", note: "Observed.", observedAt: NOW }],
      source: { adapter: "html", url: "https://tours.example/guestbook" },
      confidence: 0.8,
      execution: { adapter: "html-read", params: { pageUrl: "https://tours.example/guestbook" } },
      verification: { strategy: "read_text", description: "Read." },
    },
    NOW,
  );
}

function testBundle() {
  const discovered = discoverCapabilities([extractPage(HTML, "https://tours.example/")], NOW).capabilities;
  const read = discovered.find((item) => item.id === "read_site_overview");
  if (!read) throw new Error("fixture read missing");
  return buildAgentBundle({
    site: { url: "https://tours.example/", title: "Tours" },
    capabilities: [
      read,
      apiCapability(),
      approvalGatedCapability(),
      ...discovered.filter((item) => item.invocation.kind === "site_action"),
    ],
    publishable: (capability) =>
      capability.id === "read_site_overview" || capability.id === "api_list_tours" || capability.id === "read_guestbook",
    generatedAt: NOW,
  });
}

describe("WebMCP tools and emitter", () => {
  it("exposes only runnable low-risk read tools without approval requirements", () => {
    const bundle = testBundle();
    const tools = buildWebMcpTools(bundle);
    expect(tools.map((tool) => tool.name).sort()).toEqual(["api_list_tours", "read_site_overview"]);
    expect(tools.every((tool) => tool.inputSchema.type === "object")).toBe(true);
    expect(tools.every((tool) => tool.capabilityId === tool.name)).toBe(true);

    const manifest = buildWebMcpManifest(bundle, { exposedTo: ["https://assistant.example"] });
    expect(manifest.schemaVersion).toBe("1");
    expect(manifest.tools.every((tool) => tool.exposedTo?.[0] === "https://assistant.example")).toBe(true);
  });

  it("registers tools into a model context and forwards arguments and AbortSignal", async () => {
    const bundle = testBundle();
    const registered: Array<{
      name: string;
      description: string;
      execute: (args: unknown, options?: { signal?: AbortSignal }) => Promise<unknown>;
    }> = [];
    const unregistered: string[] = [];
    let disposed = 0;
    const context: WebMcpModelContext = {
      registerTool(tool) {
        registered.push({ name: tool.name, description: tool.description, execute: tool.execute });
        return () => {
          disposed += 1;
        };
      },
      unregisterTool(name) {
        unregistered.push(name);
      },
    };
    const calls: Array<{ tool: string; args: Record<string, unknown>; signal?: AbortSignal }> = [];
    const runtime = createWebMcpRuntime({
      context,
      bundle,
      exposedTo: ["https://assistant.example"],
      execute: async (tool, args, callOptions) => {
        calls.push({ tool: tool.name, args, ...(callOptions.signal ? { signal: callOptions.signal } : {}) });
        return `result:${tool.name}`;
      },
    });
    expect(runtime.registered.sort()).toEqual(["api_list_tours", "read_site_overview"]);
    expect(registered.map((tool) => tool.name).sort()).toEqual(["api_list_tours", "read_site_overview"]);

    const controller = new AbortController();
    const target = registered.find((tool) => tool.name === "api_list_tours");
    if (!target) throw new Error("api tool not registered");
    expect(await target.execute({ limit: 2 }, { signal: controller.signal })).toBe("result:api_list_tours");
    expect(calls.at(-1)).toEqual({ tool: "api_list_tours", args: { limit: 2 }, signal: controller.signal });

    await expect(target.execute("not-an-object")).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
    await expect(target.execute({}, { signal: controller.signal })).resolves.toBe("result:api_list_tours");
    controller.abort();
    await expect(target.execute({}, { signal: controller.signal })).rejects.toMatchObject({ code: "REQUEST_CANCELLED" });

    runtime.dispose();
    expect(unregistered.sort()).toEqual(["api_list_tours", "read_site_overview"]);
    expect(disposed).toBe(2);
    expect(runtime.registered).toEqual([]);
  });

  it("is a no-op when no WebMCP model context is available", () => {
    const runtime = createWebMcpRuntime({
      context: undefined,
      bundle: testBundle(),
      execute: async () => "never",
    });
    expect(runtime.registered).toEqual([]);
    expect(() => runtime.dispose()).not.toThrow();
  });

  it("emits a self-contained browser scaffold that registers tools and forwards signals", async () => {
    const bundle = testBundle();
    const scaffold = emitWebMcpScaffold(bundle, { exposedTo: ["https://assistant.example"] });
    expect(scaffold).toContain("modelContext");
    expect(scaffold).toContain("AbortSignal");
    expect(scaffold).toContain("read_site_overview");
    expect(scaffold).not.toContain("</script");

    const sandbox: { XvoisWebMcp?: { tools: unknown[]; register: (context: unknown, handlers: unknown) => () => void } } = {};
    new Function("globalThis", `${scaffold}; return globalThis.XvoisWebMcp;`)(sandbox);
    expect(sandbox.XvoisWebMcp?.tools).toHaveLength(2);

    const registered: Array<{
      name: string;
      exposedTo?: string[];
      execute: (args: unknown, options?: { signal?: AbortSignal }) => Promise<unknown>;
    }> = [];
    const context = {
      registerTool(tool: (typeof registered)[number]) {
        registered.push(tool);
        return () => undefined;
      },
    };
    const handlerCalls: Array<{ args: unknown; signal?: AbortSignal }> = [];
    const dispose = sandbox.XvoisWebMcp?.register(context, {
      api_list_tours: async (args: unknown, options?: { signal?: AbortSignal }) => {
        handlerCalls.push({ args, ...(options?.signal ? { signal: options.signal } : {}) });
        return { ok: true };
      },
    });
    expect(typeof dispose).toBe("function");
    expect(registered.map((tool) => tool.name).sort()).toEqual(["api_list_tours", "read_site_overview"]);
    expect(registered[0]?.exposedTo).toEqual(["https://assistant.example"]);

    const controller = new AbortController();
    const apiTool = registered.find((tool) => tool.name === "api_list_tours");
    if (!apiTool) throw new Error("api tool missing");
    expect(await apiTool.execute({ limit: 3 }, { signal: controller.signal })).toEqual({ ok: true });
    expect(handlerCalls.at(-1)).toEqual({ args: { limit: 3 }, signal: controller.signal });
    const readTool = registered.find((tool) => tool.name === "read_site_overview");
    if (!readTool) throw new Error("read tool missing");
    await expect(readTool.execute({ topic: "prices" })).rejects.toThrow(/No handler/);
    controller.abort();
    await expect(apiTool.execute({}, { signal: controller.signal })).rejects.toThrow(/cancelled/i);
  });

  it("adds WebMCP artifacts to the Open Agentic Web bundle", () => {
    const files = buildOawArtifacts(testBundle()).files;
    expect(files["webmcp.js"]).toContain("XvoisWebMcp");
    const manifest = JSON.parse(files["webmcp-tools.json"] ?? "{}") as { schemaVersion: string; tools: Array<{ name: string }> };
    expect(manifest.schemaVersion).toBe("1");
    expect(manifest.tools.map((tool) => tool.name).sort()).toEqual(["api_list_tours", "read_site_overview"]);
    expect(validateOawArtifacts(files)).toEqual({ ok: true, issues: [] });
  });
});
