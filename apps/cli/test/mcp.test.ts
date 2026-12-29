import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough, Readable, Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import type { AiProvider, StructuredRequest } from "@xvois/ai";
import { TEXT_OUTPUT, buildAgentBundle, makeCapability, type CapabilityDefinition, type InvocationDefinition } from "@xvois/compiler";
import { buildOawArtifacts } from "@xvois/protocol-adapters";
import { verifyCapability } from "@xvois/trust";
import { XvoisError, XVOIS_VERSION } from "@xvois/shared";
import {
  createMcpSession,
  MCP_LATEST_PROTOCOL_VERSION,
  MCP_PROTOCOL_VERSIONS,
  runMcpServer,
  type McpServerOptions,
  type McpSession,
} from "../src/mcp.js";

const NOW = "2026-01-01T00:00:00.000Z";
const PAGE_URL = "https://tours.example/";
const PAGE_TEXT = "Harbor Tours. Daily sailing trips depart at 9am from the harbor.";
const API_URL = "https://tours.example/api/tours";

function capability(
  overrides: Partial<CapabilityDefinition> & Pick<CapabilityDefinition, "id" | "invocation" | "inputSchema">,
): CapabilityDefinition {
  return makeCapability(
    {
      id: overrides.id,
      name: overrides.name ?? overrides.id,
      description: overrides.description ?? `Capability ${overrides.id}.`,
      inputSchema: overrides.inputSchema,
      outputSchema: overrides.outputSchema ?? TEXT_OUTPUT,
      invocation: overrides.invocation,
      preconditions: overrides.preconditions ?? [],
      permissions: overrides.permissions ?? [{ scope: "site:read", reason: "Reads public data.", requiresApproval: false }],
      riskLevel: overrides.riskLevel ?? "low",
      evidence: overrides.evidence ?? [],
      source: overrides.source ?? { adapter: "test", url: PAGE_URL },
      confidence: overrides.confidence ?? 0.9,
      execution: overrides.execution ?? { adapter: "test" },
      verification: overrides.verification ?? { strategy: "read_text", description: "Definition-level test." },
    },
    NOW,
  );
}

function readCapability(): CapabilityDefinition {
  return capability({
    id: "read_site_overview",
    name: "Read site overview",
    description: "Read the public content of the site and answer a question about it.",
    inputSchema: {
      type: "object",
      properties: { topic: { type: "string", description: "What the visitor wants to know." } },
      required: ["topic"],
      additionalProperties: false,
    },
    invocation: { kind: "read_page", pageUrl: PAGE_URL } satisfies InvocationDefinition,
    execution: { adapter: "html-read", params: { pageUrl: PAGE_URL } },
    evidence: [{ type: "page", url: PAGE_URL, note: "Observed page.", observedAt: NOW }],
    source: { adapter: "html", url: PAGE_URL },
  });
}

function apiCapability(): CapabilityDefinition {
  return capability({
    id: "api_list_tours",
    name: "List public tours",
    description: "GET /api/tours from the site OpenAPI description.",
    inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
    outputSchema: { type: "object" },
    invocation: { kind: "api_read", url: API_URL, method: "GET" },
    execution: { adapter: "http-get", params: { url: API_URL, method: "GET", access: "public" } },
    verification: { strategy: "api_probe", description: "Check that GET returns a 2xx response and a body." },
    evidence: [{ type: "source", url: "https://tours.example/openapi.json", note: "OpenAPI operation listTours.", observedAt: NOW }],
    source: { adapter: "openapi", url: "https://tours.example/openapi.json" },
  });
}

function formCapability(): CapabilityDefinition {
  return capability({
    id: "submit_booking",
    name: "Submit booking",
    description: "Submit the booking form.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", description: "Guest name." } },
      required: ["name"],
    },
    invocation: { kind: "site_action", actionName: "submit_booking_handler", method: "POST" },
    permissions: [{ scope: "site:write", reason: "Sends visitor data to the website.", requiresApproval: true }],
    riskLevel: "medium",
    evidence: [{ type: "dom", url: PAGE_URL, locator: "form:nth-of-type(1)", note: "Observed booking form.", observedAt: NOW }],
    source: { adapter: "html", url: PAGE_URL },
    verification: { strategy: "manual_review", description: "Owner must confirm the handler." },
  });
}

function extraApiCapability(): CapabilityDefinition {
  return capability({
    id: "api_list_members",
    name: "List public members",
    description: "GET /api/members from the site OpenAPI description.",
    inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
    outputSchema: { type: "object" },
    invocation: { kind: "api_read", url: "https://tours.example/api/members", method: "GET" },
    execution: { adapter: "http-get", params: { url: "https://tours.example/api/members", method: "GET", access: "public" } },
    verification: { strategy: "api_probe", description: "Check that GET returns a 2xx response and a body." },
    evidence: [
      {
        type: "source",
        url: "https://tours.example/openapi.json",
        note: "OpenAPI operation listMembers.",
        observedAt: NOW,
      },
    ],
    source: { adapter: "openapi", url: "https://tours.example/openapi.json" },
  });
}

async function verify(candidate: CapabilityDefinition, passed: boolean): Promise<CapabilityDefinition> {
  const outcome = await verifyCapability(
    candidate,
    async () => ({ passed, note: passed ? "Definition-level test passed." : "Needs owner review." }),
    NOW,
  );
  return outcome.capability;
}

async function writeBundle(capabilities: CapabilityDefinition[]): Promise<{ directory: string; cleanup: () => Promise<void> }> {
  const bundle = buildAgentBundle({
    site: { url: PAGE_URL, title: "Harbor Tours" },
    capabilities,
    publishable: (item) => item.status === "verified",
    generatedAt: NOW,
  });
  const files = buildOawArtifacts(bundle).files;
  const directory = await mkdtemp(join(tmpdir(), "xvois-mcp-"));
  for (const [relative, content] of Object.entries(files)) {
    const filePath = join(directory, relative);
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, content, "utf8");
  }
  return { directory, cleanup: () => rm(directory, { recursive: true, force: true }) };
}

function mockProvider(overrides?: { onRequest?: (request: StructuredRequest) => void; error?: Error }): AiProvider {
  return {
    name: "mock",
    model: "mock-model",
    async generateStructured(request, schema) {
      overrides?.onRequest?.(request);
      if (overrides?.error) throw overrides.error;
      return {
        data: schema.parse({
          answer: "Daily sailing trips depart at 9am.",
          quote: "daily sailing trips depart at 9am",
          sourceUrl: PAGE_URL,
        }),
        usage: { inputTokens: 10, outputTokens: 5 },
        model: "mock-model",
      };
    },
  };
}

interface Harness {
  session: McpSession;
  calls: { pages: string[]; apis: string[]; model: number };
  cleanup: () => Promise<void>;
}

async function createHarness(overrides: Partial<McpServerOptions> = {}, capabilities?: CapabilityDefinition[]): Promise<Harness> {
  const capabilityList = capabilities ?? [
    await verify(readCapability(), true),
    await verify(apiCapability(), true),
    await verify(formCapability(), false),
  ];
  const fixture = await writeBundle(capabilityList);
  const calls = { pages: [] as string[], apis: [] as string[], model: 0 };
  const session = await createMcpSession({
    bundleDir: fixture.directory,
    grantedScopes: ["site:read"],
    provider: mockProvider({
      onRequest: () => {
        calls.model += 1;
      },
    }),
    loadPage: async (url) => {
      calls.pages.push(url);
      return { url, title: "Harbor Tours", text: PAGE_TEXT };
    },
    loadApi: async (url) => {
      calls.apis.push(url);
      return { url, status: 200, contentType: "application/json", text: '{"tours":["harbor"]}' };
    },
    log: () => {},
    ...overrides,
  });
  return {
    session,
    calls,
    cleanup: async () => {
      await fixture.cleanup();
    },
  };
}

async function setup(overrides: Partial<McpServerOptions> = {}, capabilities?: CapabilityDefinition[]): Promise<Harness> {
  const harness = await createHarness(overrides, capabilities);
  await harness.session.handle({
    jsonrpc: "2.0",
    id: 0,
    method: "initialize",
    params: { protocolVersion: "2025-06-18" },
  });
  return harness;
}

interface TestResponse {
  jsonrpc?: string;
  id?: string | number | null;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

let nextId = 1;
async function request(session: McpSession, method: string, params?: unknown, id: string | number = nextId++): Promise<TestResponse> {
  const response = await session.handle({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
  if (!response) throw new Error("Expected a JSON-RPC response.");
  return response as TestResponse;
}

describe("MCP server handshake", () => {
  it("responds to initialize with the negotiated protocol version and tool capability", async () => {
    const harness = await setup();
    try {
      const response = await request(harness.session, "initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test-client", version: "1.0.0" },
      });
      expect(response.jsonrpc).toBe("2.0");
      expect(response.result.protocolVersion).toBe("2025-06-18");
      expect(response.result.capabilities.tools).toBeDefined();
      expect(response.result.serverInfo).toEqual({ name: "xvois", version: XVOIS_VERSION });
    } finally {
      await harness.cleanup();
    }
  });

  it("negotiates every supported protocol version and reports the newest as latest", async () => {
    expect(MCP_PROTOCOL_VERSIONS.length).toBeGreaterThan(0);
    expect(new Set(MCP_PROTOCOL_VERSIONS).size).toBe(MCP_PROTOCOL_VERSIONS.length);
    expect(MCP_PROTOCOL_VERSIONS).toEqual([...MCP_PROTOCOL_VERSIONS].sort());
    expect(MCP_LATEST_PROTOCOL_VERSION).toBe(MCP_PROTOCOL_VERSIONS.at(-1));
    const harness = await setup();
    try {
      for (const protocolVersion of MCP_PROTOCOL_VERSIONS) {
        const response = await request(harness.session, "initialize", { protocolVersion });
        expect(response.result.protocolVersion).toBe(protocolVersion);
      }
    } finally {
      await harness.cleanup();
    }
  });

  it("falls back to the latest protocol version for unknown client versions", async () => {
    const harness = await setup();
    try {
      const response = await request(harness.session, "initialize", { protocolVersion: "1999-01-01" });
      expect(response.result.protocolVersion).toBe("2025-06-18");
    } finally {
      await harness.cleanup();
    }
  });

  it("does not answer notifications", async () => {
    const harness = await setup();
    try {
      const response = await harness.session.handle({ jsonrpc: "2.0", method: "notifications/initialized" });
      expect(response).toBeUndefined();
    } finally {
      await harness.cleanup();
    }
  });

  it("answers ping", async () => {
    const harness = await setup();
    try {
      const response = await request(harness.session, "ping", undefined, 42);
      expect(response).toEqual({ jsonrpc: "2.0", id: 42, result: {} });
    } finally {
      await harness.cleanup();
    }
  });
});

describe("MCP tools/list", () => {
  it("lists only published capabilities with schemas and annotations", async () => {
    const harness = await setup();
    try {
      const response = await request(harness.session, "tools/list");
      const tools = response.result.tools as Array<{
        name: string;
        inputSchema: { type?: string };
        outputSchema?: unknown;
        annotations: { readOnlyHint: boolean; destructiveHint: boolean };
      }>;
      expect(tools.map((tool) => tool.name).sort()).toEqual(["api_list_tours", "read_site_overview"]);
      expect(tools.every((tool) => tool.inputSchema.type === "object")).toBe(true);
      const read = tools.find((tool) => tool.name === "read_site_overview");
      const api = tools.find((tool) => tool.name === "api_list_tours");
      expect(read?.outputSchema).toBeDefined();
      expect(api?.outputSchema).toBeUndefined();
      expect(read?.annotations.readOnlyHint).toBe(true);
      expect(read?.annotations.destructiveHint).toBe(false);
      expect(tools.some((tool) => tool.name === "submit_booking")).toBe(false);
    } finally {
      await harness.cleanup();
    }
  });
});

describe("MCP tools/list pagination", () => {
  async function threeToolHarness(overrides: Partial<McpServerOptions> = {}): Promise<Harness> {
    return setup(overrides, [
      await verify(readCapability(), true),
      await verify(apiCapability(), true),
      await verify(extraApiCapability(), true),
    ]);
  }

  it("returns every tool in one page and omits nextCursor when everything fits", async () => {
    const harness = await threeToolHarness();
    try {
      const response = await request(harness.session, "tools/list");
      expect((response.result.tools as Array<{ name: string }>).map((tool) => tool.name)).toEqual([
        "api_list_members",
        "api_list_tours",
        "read_site_overview",
      ]);
      expect(response.result.nextCursor).toBeUndefined();
    } finally {
      await harness.cleanup();
    }
  });

  it("paginates tools with an opaque cursor and preserves stable ordering", async () => {
    const harness = await threeToolHarness({ toolsPageSize: 2 });
    try {
      const first = await request(harness.session, "tools/list");
      const firstNames = (first.result.tools as Array<{ name: string }>).map((tool) => tool.name);
      expect(firstNames).toEqual(["api_list_members", "api_list_tours"]);
      const cursor = first.result.nextCursor;
      expect(typeof cursor).toBe("string");

      const second = await request(harness.session, "tools/list", { cursor });
      expect((second.result.tools as Array<{ name: string }>).map((tool) => tool.name)).toEqual(["read_site_overview"]);
      expect(second.result.nextCursor).toBeUndefined();

      expect([...firstNames, ...(second.result.tools as Array<{ name: string }>).map((tool) => tool.name)]).toEqual([
        "api_list_members",
        "api_list_tours",
        "read_site_overview",
      ]);
    } finally {
      await harness.cleanup();
    }
  });

  it("rejects malformed, non-string, and out-of-range cursors", async () => {
    const harness = await threeToolHarness({ toolsPageSize: 2 });
    try {
      for (const params of [{ cursor: 42 }, { cursor: "" }, { cursor: "not-a-cursor" }, { cursor: "eyJvZmZzZXQiOjk5fQ" }]) {
        const response = await request(harness.session, "tools/list", params);
        expect(response.error?.code).toBe(-32602);
        expect(response.error?.message).toMatch(/cursor/i);
      }
    } finally {
      await harness.cleanup();
    }
  });
});

describe("MCP protocol validation", () => {
  it("rejects a request without the jsonrpc version", async () => {
    const harness = await setup();
    try {
      const response = await harness.session.handle({ id: 5, method: "ping" });
      expect(response?.error?.code).toBe(-32600);
      expect(response?.id).toBe(5);
    } finally {
      await harness.cleanup();
    }
  });

  it("rejects a non-scalar request id", async () => {
    const harness = await setup();
    try {
      const response = await harness.session.handle({ jsonrpc: "2.0", id: { bad: true }, method: "ping" });
      expect(response?.error?.code).toBe(-32600);
      expect(response?.id).toBeNull();
    } finally {
      await harness.cleanup();
    }
  });

  it("requires initialize before listing or calling tools", async () => {
    const harness = await createHarness();
    try {
      const listed = await harness.session.handle({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      expect(listed?.error?.code).toBe(-32002);
      expect(listed?.error?.message).toContain("initialize");

      const ping = await harness.session.handle({ jsonrpc: "2.0", id: 2, method: "ping" });
      expect(ping?.result).toEqual({});

      await harness.session.handle({ jsonrpc: "2.0", id: 3, method: "initialize", params: {} });
      const after = await harness.session.handle({ jsonrpc: "2.0", id: 4, method: "tools/list" });
      expect(after?.result?.tools).toBeDefined();
    } finally {
      await harness.cleanup();
    }
  });

  it("sanitizes the method name in diagnostics", async () => {
    const logs: string[] = [];
    const harness = await setup({ log: (line) => logs.push(line) });
    try {
      const response = await harness.session.handle({ jsonrpc: "2.0", method: "evil\n[mcp] forged entry" });
      expect(response).toBeUndefined();
      expect(logs.length).toBeGreaterThan(0);
      expect(logs.at(-1)).not.toMatch(/[\r\n]/);
    } finally {
      await harness.cleanup();
    }
  });
});

describe("MCP tool exposure", () => {
  it("does not advertise capability kinds the runtime cannot execute", async () => {
    const navigate = await verify(
      capability({
        id: "open_site_page",
        name: "Open a site page",
        description: "Navigate to a public page.",
        inputSchema: {
          type: "object",
          properties: { path: { type: "string", enum: ["/tours"] } },
          required: ["path"],
        },
        invocation: { kind: "navigate", pageUrl: PAGE_URL },
        execution: { adapter: "html-navigate", params: { pageUrl: PAGE_URL } },
        verification: { strategy: "navigation_list", description: "Paths observed." },
      }),
      true,
    );
    const harness = await setup({}, [await verify(readCapability(), true), navigate]);
    try {
      const listed = await request(harness.session, "tools/list");
      expect((listed.result.tools as Array<{ name: string }>).map((tool) => tool.name)).toEqual(["read_site_overview"]);

      const called = await request(harness.session, "tools/call", { name: "open_site_page", arguments: { path: "/tours" } });
      expect(called.result.isError).toBe(true);
      expect(called.result.content[0].text).toContain("UNSUPPORTED_CAPABILITY");
    } finally {
      await harness.cleanup();
    }
  });
});

describe("MCP tools/call", () => {
  it("never executes a tool from a notification", async () => {
    const harness = await setup();
    try {
      const response = await harness.session.handle({
        jsonrpc: "2.0",
        method: "tools/call",
        params: { name: "api_list_tours", arguments: {} },
      });
      expect(response).toBeUndefined();
      expect(harness.calls.apis).toEqual([]);
    } finally {
      await harness.cleanup();
    }
  });

  it("runs a published api_read capability without a model call", async () => {
    const harness = await setup();
    try {
      const response = await request(harness.session, "tools/call", { name: "api_list_tours", arguments: {} });
      expect(response.result.isError).toBe(false);
      expect(response.result.content).toEqual([{ type: "text", text: '{"tours":["harbor"]}' }]);
      expect(response.result.structuredContent).toBeUndefined();
      expect(harness.calls.apis).toEqual([API_URL]);
      expect(harness.calls.model).toBe(0);
    } finally {
      await harness.cleanup();
    }
  });

  it("runs a published read_page capability with a grounded answer", async () => {
    const harness = await setup();
    try {
      const response = await request(harness.session, "tools/call", {
        name: "read_site_overview",
        arguments: { topic: "when do trips depart" },
      });
      expect(response.result.isError).toBe(false);
      expect(response.result.content[0]).toEqual({ type: "text", text: "Daily sailing trips depart at 9am." });
      expect(response.result.structuredContent).toEqual({
        answer: "Daily sailing trips depart at 9am.",
        sourceUrl: PAGE_URL,
      });
      expect(harness.calls.pages).toEqual([PAGE_URL]);
      expect(harness.calls.model).toBe(1);
    } finally {
      await harness.cleanup();
    }
  });

  it("rate limits repeated calls to the same tool", async () => {
    const harness = await setup({ rateLimit: { maxRequests: 1, windowMs: 60_000 } });
    try {
      const first = await request(harness.session, "tools/call", { name: "api_list_tours", arguments: {} });
      expect(first.result.isError).toBe(false);

      const second = await request(harness.session, "tools/call", { name: "api_list_tours", arguments: {} });
      expect(second.result.isError).toBe(true);
      expect(second.result.content[0].text).toContain("RATE_LIMITED");
      expect(harness.calls.apis).toHaveLength(1);
    } finally {
      await harness.cleanup();
    }
  });

  it("does not charge the rate limit when arguments fail validation", async () => {
    const harness = await setup({ rateLimit: { maxRequests: 1, windowMs: 60_000 } });
    try {
      const invalid = await request(harness.session, "tools/call", { name: "read_site_overview", arguments: {} });
      expect(invalid.result.isError).toBe(true);
      expect(invalid.result.content[0].text).toContain("INVALID_ARGUMENTS");

      const valid = await request(harness.session, "tools/call", {
        name: "read_site_overview",
        arguments: { topic: "when do trips depart" },
      });
      expect(valid.result.isError).toBe(false);
      expect(harness.calls.model).toBe(1);

      const limited = await request(harness.session, "tools/call", {
        name: "read_site_overview",
        arguments: { topic: "when do trips depart" },
      });
      expect(limited.result.isError).toBe(true);
      expect(limited.result.content[0].text).toContain("RATE_LIMITED");
    } finally {
      await harness.cleanup();
    }
  });

  it("does not charge the rate limit when a call is denied before permission", async () => {
    const adminCapability = await verify(
      capability({
        id: "read_admin_area",
        name: "Read admin area",
        description: "Read an admin page.",
        inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
        invocation: { kind: "read_page", pageUrl: PAGE_URL },
        permissions: [{ scope: "site:admin", reason: "Reads admin data.", requiresApproval: false }],
      }),
      true,
    );
    const harness = await setup({ rateLimit: { maxRequests: 1, windowMs: 60_000 } }, [
      await verify(readCapability(), true),
      adminCapability,
    ]);
    try {
      const denied = await request(harness.session, "tools/call", { name: "read_admin_area", arguments: {} });
      expect(denied.result.isError).toBe(true);
      expect(denied.result.content[0].text).toContain("site:admin");

      const allowed = await request(harness.session, "tools/call", {
        name: "read_site_overview",
        arguments: { topic: "when do trips depart" },
      });
      expect(allowed.result.isError).toBe(false);
      expect(harness.calls.model).toBe(1);
    } finally {
      await harness.cleanup();
    }
  });

  it("only runs an approval-required capability when --approve (userConfirmed) is set", async () => {
    const gated = await verify(
      capability({
        id: "read_guestbook",
        name: "Read guestbook",
        description: "Read the guestbook page.",
        inputSchema: {
          type: "object",
          properties: { topic: { type: "string", description: "What to find." } },
          required: ["topic"],
          additionalProperties: false,
        },
        invocation: { kind: "read_page", pageUrl: PAGE_URL },
        permissions: [{ scope: "site:read", reason: "Reads guestbook content.", requiresApproval: true }],
        riskLevel: "low",
      }),
      true,
    );
    const withoutApproval = await setup({}, [gated]);
    try {
      const denied = await request(withoutApproval.session, "tools/call", {
        name: "read_guestbook",
        arguments: { topic: "notes" },
      });
      expect(denied.result.isError).toBe(true);
      expect(denied.result.content[0].text).toContain("confirmation");
      expect(withoutApproval.calls.model).toBe(0);
    } finally {
      await withoutApproval.cleanup();
    }

    const withApproval = await setup({ userConfirmed: true }, [gated]);
    try {
      const allowed = await request(withApproval.session, "tools/call", {
        name: "read_guestbook",
        arguments: { topic: "notes" },
      });
      expect(allowed.result.isError).toBe(false);
      expect(withApproval.calls.model).toBe(1);
    } finally {
      await withApproval.cleanup();
    }
  });

  it("keeps rate-limit buckets per tool", async () => {
    const harness = await setup({ rateLimit: { maxRequests: 1, windowMs: 60_000 } });
    try {
      await request(harness.session, "tools/call", { name: "api_list_tours", arguments: {} });
      const read = await request(harness.session, "tools/call", {
        name: "read_site_overview",
        arguments: { topic: "when do trips depart" },
      });
      expect(read.result.isError).toBe(false);

      const secondApi = await request(harness.session, "tools/call", { name: "api_list_tours", arguments: {} });
      expect(secondApi.result.isError).toBe(true);
      expect(secondApi.result.content[0].text).toContain("RATE_LIMITED");
    } finally {
      await harness.cleanup();
    }
  });

  it("denies a call when the required scope was not granted", async () => {
    const harness = await setup({ grantedScopes: [] });
    try {
      const response = await request(harness.session, "tools/call", { name: "api_list_tours", arguments: {} });
      expect(response.result.isError).toBe(true);
      expect(response.result.content[0].text).toContain("site:read");
      expect(harness.calls.apis).toEqual([]);
    } finally {
      await harness.cleanup();
    }
  });

  it("rejects invalid arguments before loading anything", async () => {
    const harness = await setup();
    try {
      const response = await request(harness.session, "tools/call", { name: "read_site_overview", arguments: {} });
      expect(response.result.isError).toBe(true);
      expect(response.result.content[0].text).toContain("INVALID_ARGUMENTS");
      expect(harness.calls.pages).toEqual([]);
      expect(harness.calls.model).toBe(0);
    } finally {
      await harness.cleanup();
    }
  });

  it("reports a loader failure as a tool error instead of a protocol error", async () => {
    const harness = await setup({
      loadApi: async () => {
        throw new XvoisError("FETCH_FAILED", "HTTP 500");
      },
    });
    try {
      const response = await request(harness.session, "tools/call", { name: "api_list_tours", arguments: {} });
      expect(response.error).toBeUndefined();
      expect(response.result.isError).toBe(true);
      expect(response.result.content[0].text).toContain("API_LOAD_FAILED");
    } finally {
      await harness.cleanup();
    }
  });

  it("refuses an unknown tool name", async () => {
    const harness = await setup();
    try {
      const response = await request(harness.session, "tools/call", { name: "missing_tool", arguments: {} });
      expect(response.result).toBeUndefined();
      expect(response.error.code).toBe(-32602);
      expect(response.error.message).toContain("Unknown tool");
    } finally {
      await harness.cleanup();
    }
  });

  it("refuses a held-back capability even when the caller names it directly", async () => {
    const harness = await setup({ userConfirmed: true, grantedScopes: ["site:write"] });
    try {
      const response = await request(harness.session, "tools/call", { name: "submit_booking", arguments: { name: "Ada" } });
      expect(response.error.code).toBe(-32602);
      expect(response.error.message).toContain("held back");
    } finally {
      await harness.cleanup();
    }
  });

  it("rejects a tools/call without a tool name", async () => {
    const harness = await setup();
    try {
      const response = await request(harness.session, "tools/call", { arguments: {} });
      expect(response.error.code).toBe(-32602);
    } finally {
      await harness.cleanup();
    }
  });
});

describe("MCP cancellation and concurrency", () => {
  it("does not block later requests while a slow tool call is in flight", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate;
    });
    const harness = await createHarness({
      loadApi: async (url) => {
        await gate;
        return { url, status: 200, contentType: "application/json", text: '{"tours":["harbor"]}' };
      },
    });
    await harness.session.handle({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} });
    try {
      const slow = request(harness.session, "tools/call", { name: "api_list_tours", arguments: {} }, 60);
      const ping = await request(harness.session, "ping", undefined, 61);
      expect(ping.result).toEqual({});
      const listed = await request(harness.session, "tools/list", undefined, 62);
      expect((listed.result.tools as Array<{ name: string }>).length).toBeGreaterThan(0);
      release?.();
      const slowResponse = await slow;
      expect(slowResponse.id).toBe(60);
      expect(slowResponse.result.isError).toBe(false);
    } finally {
      await harness.cleanup();
    }
  });

  it("aborts an in-flight tool call on notifications/cancelled and sends no response for it", async () => {
    let started: (() => void) | undefined;
    const startedPromise = new Promise<void>((resolveStarted) => {
      started = resolveStarted;
    });
    let capturedSignal: AbortSignal | undefined;
    const harness = await createHarness({
      loadApi: (_url, context) =>
        new Promise((_resolve, reject) => {
          capturedSignal = context?.signal;
          started?.();
          context?.signal?.addEventListener("abort", () => reject(new XvoisError("REQUEST_CANCELLED", "Cancelled by client.")), {
            once: true,
          });
        }),
    });
    await harness.session.handle({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} });
    try {
      const call = harness.session.handle({
        jsonrpc: "2.0",
        id: 70,
        method: "tools/call",
        params: { name: "api_list_tours", arguments: {} },
      });
      await startedPromise;
      const cancel = harness.session.handle({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: 70, reason: "User cancelled" },
      });
      expect(await cancel).toBeUndefined();
      expect(capturedSignal?.aborted).toBe(true);
      expect(await call).toBeUndefined();

      const ping = await request(harness.session, "ping", undefined, 71);
      expect(ping.result).toEqual({});
    } finally {
      await harness.cleanup();
    }
  });

  it("ignores cancellation for unknown or already completed requests", async () => {
    const harness = await setup();
    try {
      const cancel = await harness.session.handle({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: 12345 },
      });
      expect(cancel).toBeUndefined();
      const malformed = await harness.session.handle({
        jsonrpc: "2.0",
        method: "notifications/cancelled",
        params: { requestId: { bad: true } },
      });
      expect(malformed).toBeUndefined();
      const ping = await request(harness.session, "ping", undefined, 72);
      expect(ping.result).toEqual({});
    } finally {
      await harness.cleanup();
    }
  });
});

describe("MCP stdio transport", () => {
  async function runInput(options: McpServerOptions, input: Array<string | Buffer>) {
    const chunks: Buffer[] = [];
    const output = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(Buffer.from(chunk as Uint8Array));
        callback();
      },
    });
    const logs: string[] = [];
    await runMcpServer({
      ...options,
      input: Readable.from(input),
      output,
      log: (line) => logs.push(line),
    });
    const raw = Buffer.concat(chunks).toString("utf8");
    const messages = raw
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    return { raw, messages, logs };
  }

  function runLines(options: McpServerOptions, lines: string[]) {
    return runInput(
      options,
      lines.map((line) => `${line}\n`),
    );
  }

  it("writes one JSON-RPC message per line and keeps diagnostics out of stdout", async () => {
    const fixture = await writeBundle([await verify(readCapability(), true), await verify(apiCapability(), true)]);
    try {
      const { raw, messages, logs } = await runLines(
        {
          bundleDir: fixture.directory,
          grantedScopes: ["site:read"],
          provider: mockProvider(),
          loadPage: async (url) => ({ url, title: "Harbor Tours", text: PAGE_TEXT }),
          loadApi: async (url) => ({ url, status: 200, contentType: "application/json", text: "{}" }),
        },
        [
          JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }),
          JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
          JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
        ],
      );
      expect(messages).toHaveLength(2);
      expect(messages.every((message) => message.jsonrpc === "2.0")).toBe(true);
      expect(messages.map((message) => message.id)).toEqual([1, 2]);
      expect(
        raw
          .trim()
          .split("\n")
          .every((line) => line.startsWith("{")),
      ).toBe(true);
      expect(logs.length).toBeGreaterThan(0);
      for (const log of logs) expect(raw).not.toContain(log);
    } finally {
      await fixture.cleanup();
    }
  });

  it("returns a parse error for malformed JSON and keeps serving", async () => {
    const fixture = await writeBundle([await verify(apiCapability(), true)]);
    try {
      const { messages } = await runLines(
        {
          bundleDir: fixture.directory,
          grantedScopes: ["site:read"],
          loadApi: async (url) => ({ url, status: 200, contentType: "application/json", text: "{}" }),
        },
        ["{not json", JSON.stringify({ jsonrpc: "2.0", id: "abc", method: "ping" })],
      );
      expect(messages).toHaveLength(2);
      expect((messages[0]?.error as { code: number } | undefined)?.code).toBe(-32700);
      expect(messages[0]?.id).toBeNull();
      expect(messages[1]).toMatchObject({ jsonrpc: "2.0", id: "abc", result: {} });
    } finally {
      await fixture.cleanup();
    }
  });

  it("rejects an oversized message and keeps serving", async () => {
    const fixture = await writeBundle([await verify(apiCapability(), true)]);
    try {
      const oversized = JSON.stringify({ jsonrpc: "2.0", id: 9, method: "ping", params: { padding: "x".repeat(1_000_001) } });
      const { messages } = await runLines(
        {
          bundleDir: fixture.directory,
          grantedScopes: ["site:read"],
          loadApi: async (url) => ({ url, status: 200, contentType: "application/json", text: "{}" }),
        },
        [oversized, JSON.stringify({ jsonrpc: "2.0", id: 10, method: "ping" })],
      );
      expect(messages).toHaveLength(2);
      const firstError = messages[0]?.error as { code?: number; message?: string } | undefined;
      expect(firstError?.code).toBe(-32600);
      expect(firstError?.message).toMatch(/too large|exceeds/i);
      expect(messages[1]).toMatchObject({ jsonrpc: "2.0", id: 10, result: {} });
    } finally {
      await fixture.cleanup();
    }
  });

  it("rejects an oversized line split across chunks and keeps serving", async () => {
    const fixture = await writeBundle([await verify(apiCapability(), true)]);
    try {
      const oversized = Buffer.alloc(1_200_000, 0x78);
      const { messages } = await runInput(
        {
          bundleDir: fixture.directory,
          grantedScopes: ["site:read"],
          loadApi: async (url) => ({ url, status: 200, contentType: "application/json", text: "{}" }),
        },
        [
          oversized.subarray(0, 300_000),
          oversized.subarray(300_000, 700_000),
          oversized.subarray(700_000),
          Buffer.from("\n"),
          Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", id: 11, method: "ping" })}\n`),
        ],
      );
      expect(messages).toHaveLength(2);
      expect((messages[0]?.error as { code: number } | undefined)?.code).toBe(-32600);
      expect(messages[1]).toMatchObject({ jsonrpc: "2.0", id: 11, result: {} });
    } finally {
      await fixture.cleanup();
    }
  });

  it("ignores blank lines", async () => {
    const fixture = await writeBundle([await verify(apiCapability(), true)]);
    try {
      const { messages } = await runLines(
        {
          bundleDir: fixture.directory,
          grantedScopes: ["site:read"],
          loadApi: async (url) => ({ url, status: 200, contentType: "application/json", text: "{}" }),
        },
        ["", "   ", JSON.stringify({ jsonrpc: "2.0", id: 7, method: "ping" })],
      );
      expect(messages).toEqual([{ jsonrpc: "2.0", id: 7, result: {} }]);
    } finally {
      await fixture.cleanup();
    }
  });

  it("processes slow calls concurrently and lets a cancellation notification abort them over stdio", async () => {
    const fixture = await writeBundle([await verify(apiCapability(), true)]);
    const input = new PassThrough();
    let releaseLoader: ((error?: Error) => void) | undefined;
    try {
      const messages: Array<Record<string, unknown>> = [];
      let buffered = "";
      let waitingFor: number | undefined;
      let waiter: (() => void) | undefined;
      const output = new Writable({
        write(chunk, _encoding, callback) {
          buffered += Buffer.from(chunk as Uint8Array).toString("utf8");
          const lines = buffered.split("\n");
          buffered = lines.pop() ?? "";
          for (const line of lines) {
            if (!line.trim()) continue;
            messages.push(JSON.parse(line) as Record<string, unknown>);
          }
          if (waitingFor !== undefined && messages.some((message) => message.id === waitingFor)) {
            waiter?.();
            waiter = undefined;
            waitingFor = undefined;
          }
          callback();
        },
      });
      async function waitForId(id: number, timeoutMs: number): Promise<boolean> {
        if (messages.some((message) => message.id === id)) return true;
        waitingFor = id;
        return await new Promise<boolean>((resolveWait) => {
          const timer = setTimeout(() => {
            waiter = undefined;
            waitingFor = undefined;
            resolveWait(false);
          }, timeoutMs);
          waiter = () => {
            clearTimeout(timer);
            resolveWait(true);
          };
        });
      }
      let startedResolve: (() => void) | undefined;
      const started = new Promise<void>((resolveStarted) => {
        startedResolve = resolveStarted;
      });
      let capturedSignal: AbortSignal | undefined;
      const running = runMcpServer({
        bundleDir: fixture.directory,
        grantedScopes: ["site:read"],
        loadApi: (url, context) =>
          new Promise((resolve, reject) => {
            if (url.endsWith("/api/tours")) {
              capturedSignal = context?.signal;
              releaseLoader = reject;
              startedResolve?.();
              context?.signal?.addEventListener("abort", () => reject(new XvoisError("REQUEST_CANCELLED", "Cancelled.")), { once: true });
              return;
            }
            resolve({ url, status: 200, contentType: "application/json", text: "{}" });
          }),
        input,
        output,
        log: () => {},
      });
      input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`);
      input.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "api_list_tours", arguments: {} } })}\n`,
      );
      await started;
      input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "ping" })}\n`);
      const pingArrivedWhileSlowCallPending = await waitForId(3, 300);
      expect(pingArrivedWhileSlowCallPending).toBe(true);
      expect(messages.some((message) => message.id === 2)).toBe(false);
      input.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 2, reason: "stop" } })}\n`);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(capturedSignal?.aborted).toBe(true);
      input.end();
      await running;
      expect(messages.some((message) => message.id === 2)).toBe(false);
      expect(messages.some((message) => message.id === 3)).toBe(true);
    } finally {
      releaseLoader?.(new XvoisError("REQUEST_CANCELLED", "Cleanup."));
      input.end();
      await fixture.cleanup();
    }
  }, 15000);
});
