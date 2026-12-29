import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AiProvider } from "@xvois/ai";
import { TEXT_OUTPUT, buildAgentBundle, makeCapability, type CapabilityDefinition } from "@xvois/compiler";
import { buildOawArtifacts } from "@xvois/protocol-adapters";
import { verifyCapability } from "@xvois/trust";
import { createMcpSession } from "../src/mcp.js";

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function randomJson(rng: () => number, depth = 0): unknown {
  const kind = Math.floor(rng() * 8);
  if (depth > 2 || kind === 0) return null;
  if (kind === 1) return rng() < 0.5;
  if (kind === 2) return Math.floor(rng() * 1_000_000) - 500_000;
  if (kind === 3) return `s${Math.floor(rng() * 1_000)}`;
  if (kind === 4) return 1.5;
  if (kind === 5) return Array.from({ length: Math.floor(rng() * 4) }, () => randomJson(rng, depth + 1));
  if (kind === 6) return undefined;
  const record: Record<string, unknown> = {};
  for (let index = 0; index < Math.floor(rng() * 4); index += 1) {
    record[`f${index}`] = randomJson(rng, depth + 1);
  }
  return record;
}

const provider: AiProvider = {
  name: "mock",
  model: "mock-model",
  async generateStructured(_request, schema) {
    return {
      data: schema.parse({
        answer: "Answer.",
        quote: "Page text.",
        sourceUrl: "https://tours.example/",
      }),
      usage: { inputTokens: 1, outputTokens: 1 },
      model: "mock-model",
    };
  },
};

const NOW = "2026-01-01T00:00:00.000Z";

async function createFuzzSession(): Promise<{ session: Awaited<ReturnType<typeof createMcpSession>>; cleanup: () => Promise<void> }> {
  const capability: CapabilityDefinition = makeCapability(
    {
      id: "read_site_overview",
      name: "Read site overview",
      description: "Read the public content of the site and answer a question about it.",
      inputSchema: {
        type: "object",
        properties: { topic: { type: "string", description: "Topic." } },
        required: ["topic"],
        additionalProperties: false,
      },
      outputSchema: TEXT_OUTPUT,
      invocation: { kind: "read_page", pageUrl: "https://tours.example/" },
      preconditions: [],
      permissions: [{ scope: "site:read", reason: "Reads public data.", requiresApproval: false }],
      riskLevel: "low",
      evidence: [{ type: "page", url: "https://tours.example/", note: "Observed.", observedAt: NOW }],
      source: { adapter: "test", url: "https://tours.example/" },
      confidence: 0.9,
      execution: { adapter: "test" },
      verification: { strategy: "read_text", description: "Definition-level test." },
    },
    NOW,
  );
  const verified = await verifyCapability(capability, async () => ({ passed: true, note: "ok" }), NOW);
  const bundle = buildAgentBundle({
    site: { url: "https://tours.example/", title: "Tours" },
    capabilities: [verified.capability],
    publishable: (item) => item.status === "verified",
    generatedAt: NOW,
  });
  const files = buildOawArtifacts(bundle).files;
  const directory = await mkdtemp(join(tmpdir(), "xvois-mcp-fuzz-"));
  for (const [relative, content] of Object.entries(files)) {
    const filePath = join(directory, relative);
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, content, "utf8");
  }
  const session = await createMcpSession({
    bundleDir: directory,
    grantedScopes: ["site:read"],
    provider,
    loadPage: async (url) => ({ url, title: "Tours", text: "Page text." }),
    log: () => {},
  });
  await session.handle({ jsonrpc: "2.0", id: 0, method: "initialize", params: {} });
  return {
    session,
    cleanup: () => rm(directory, { recursive: true, force: true }),
  };
}

describe("fuzz: MCP JSON-RPC surface", () => {
  it("always returns valid JSON-RPC responses or undefined and never throws", async () => {
    const rng = createRng(0x01234567);
    const { session, cleanup } = await createFuzzSession();
    try {
      const methods = [
        "ping",
        "tools/list",
        "tools/call",
        "initialize",
        "notifications/cancelled",
        "notifications/initialized",
        "unknown/method",
        "",
        "__proto__",
        "tools/list\n[fake]",
      ];
      const extras = [
        { cursor: randomJson(rng) },
        { name: "read_site_overview", arguments: { topic: "Page" } },
        { name: randomJson(rng), arguments: randomJson(rng) },
        { requestId: randomJson(rng) },
        { protocolVersion: randomJson(rng) },
      ];
      for (let iteration = 0; iteration < 400; iteration += 1) {
        const hasId = rng() < 0.75;
        const message: Record<string, unknown> = {
          ...(rng() < 0.85 ? { jsonrpc: "2.0" } : rng() < 0.5 ? { jsonrpc: randomJson(rng) } : {}),
          ...(rng() < 0.9 ? { method: methods[Math.floor(rng() * methods.length)] } : { method: randomJson(rng) }),
          ...(rng() < 0.7 ? { params: rng() < 0.5 ? extras[Math.floor(rng() * extras.length)] : randomJson(rng) } : {}),
          ...(hasId ? { id: rng() < 0.9 ? Math.floor(rng() * 10_000) : randomJson(rng) } : {}),
        };
        const response = await session.handle(message);
        if (response === undefined) continue;
        expect(response.jsonrpc).toBe("2.0");
        expect(response.id === null || typeof response.id === "string" || typeof response.id === "number").toBe(true);
        if ("error" in response) {
          expect(Number.isInteger(response.error.code)).toBe(true);
          expect(typeof response.error.message).toBe("string");
        } else {
          expect(typeof response.result).toBe("object");
          expect(response.result).not.toBeNull();
        }
      }
    } finally {
      await cleanup();
    }
  }, 15000);
});
