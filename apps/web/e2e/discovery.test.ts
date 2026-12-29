import { createHash } from "node:crypto";
import { describe, expect, inject, it } from "vitest";

const baseUrl = inject("baseUrl");
const get = (path: string, init: RequestInit = {}) =>
  fetch(`${baseUrl}${path}`, { ...init, headers: { "x-forwarded-for": "198.51.100.201", ...init.headers } });

describe("files for programs on the built site", () => {
  it.each([
    ["/robots.txt", "text/plain"],
    ["/sitemap.xml", "application/xml"],
    ["/llms.txt", "text/plain"],
    ["/llms-full.txt", "text/plain"],
    ["/openapi.json", "application/json"],
    ["/.well-known/ai-catalog.json", "application/ai-catalog+json"],
    ["/.well-known/api-catalog", "application/linkset+json"],
    ["/.well-known/security.txt", "text/plain"],
    ["/.well-known/agent-card.json", "application/json"],
    ["/.well-known/agent-skills/index.json", "application/json"],
    ["/.well-known/agent-skills/get-seller-price/SKILL.md", "text/markdown"],
    ["/.well-known/mcp/server-card.json", "application/mcp-server-card+json"],
    ["/.well-known/oauth-authorization-server", "application/json"],
    ["/.well-known/oauth-protected-resource", "application/json"],
    ["/.well-known/xvois-quote-schema.json", "application/"],
    ["/mcp/server-card", "application/mcp-server-card+json"],
    ["/mcp/sellers/server-card", "application/mcp-server-card+json"],
  ])("serves %s as %s", async (path, type) => {
    const response = await get(path);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain(type);
    const body = await response.text();
    expect(body.length).toBeGreaterThan(20);
    if (type.includes("json")) expect(() => JSON.parse(body)).not.toThrow();
  });

  it("leads from the home page to the catalogs", async () => {
    const link = (await get("/")).headers.get("link") ?? "";
    expect(link).toContain("</.well-known/api-catalog>");
    const head = await get("/.well-known/api-catalog", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("link")).toContain("api-catalog");
    const page = await (await get("/")).text();
    const data = /<script type="application\/ld\+json">(.+?)<\/script>/.exec(page)?.[1] ?? "";
    expect(JSON.parse(data)).toHaveProperty("@graph");
  });

  it("sends the skill that its index names", async () => {
    const { skills } = (await (await get("/.well-known/agent-skills/index.json")).json()) as {
      skills: Array<{ url: string; digest: string }>;
    };
    const skill = await fetch(new URL(skills[0]?.url ?? "", `${baseUrl}/.well-known/agent-skills/index.json`));
    const sent = Buffer.from(await skill.arrayBuffer());
    const digest = createHash("sha256").update(sent).digest("hex");
    expect(skills[0]?.digest).toBe(`sha256:${digest}`);
  });

  it("lets any MCP client find a seller and get a signed quote without signing in", async () => {
    const rpc = async (method: string, params: object) => {
      const response = await get("/mcp/sellers", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-06-18",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      expect(response.status).toBe(200);
      return ((await response.json()) as { result: Record<string, never> }).result;
    };
    const hello = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    const card = await (await get("/mcp/sellers/server-card")).json();
    expect(hello).toMatchObject({ serverInfo: { name: (card as { name: string }).name } });
    expect(await rpc("tools/call", { name: "find_sellers", arguments: { query: "acmemail.example" } })).toMatchObject({
      structuredContent: { total: 1 },
    });
    const quoted = await rpc("tools/call", { name: "request_quote", arguments: { seller: "acmemail.example", offerId: "offer_start" } });
    expect(quoted).toMatchObject({ structuredContent: { quote: { signature: { value: expect.any(String) } } } });
  });

  it("keeps the MCP server of owners behind sign-in", async () => {
    const response = await get("/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain("oauth-protected-resource");
  });
});
