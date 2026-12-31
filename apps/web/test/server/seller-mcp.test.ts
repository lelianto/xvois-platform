import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyQuote } from "@xvois/trust";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createSellerAgents } from "../../lib/server/agents.js";
import { createCommerce } from "../../lib/server/commerce.js";
import { createSellerMcp, sellerMcpPreflight, sellerTools } from "../../lib/server/seller-mcp.js";
import { createSellerDirectory, type SellerDirectory } from "../../lib/server/sellers.js";
import { createTestKey, OTHER_SELLER, TEST_KEY_ID, writeOtherSeller, writeSellerFixture } from "../seller-fixture.js";

const NOW = Date.parse("2026-12-23T08:00:00.000Z");
const SITE = "https://xvois.com";
const VERSION = "2026-07-28";
const META = { "io.modelcontextprotocol/protocolVersion": VERSION, "io.modelcontextprotocol/clientCapabilities": {} };
const key = createTestKey();

let dir: string;
let root: string;
let sellers: SellerDirectory;
let logged: unknown[];
let mcp: ReturnType<typeof createSellerMcp>;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "xvois-seller-"));
  root = await mkdtemp(join(tmpdir(), "xvois-sellers-"));
  await writeSellerFixture(dir, NOW);
  await writeOtherSeller(root, NOW);
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
  await rm(root, { recursive: true, force: true });
});
beforeEach(() => {
  logged = [];
  sellers = createSellerDirectory({
    root,
    fixed: [{ domain: "acmemail.example", dir }],
    keyFor: (domain) => (domain === "acmemail.example" ? { privateKey: key.privateKey, keyId: TEST_KEY_ID } : undefined),
    now: () => NOW,
  });
  mcp = create();
});

const create = (options: { perClient?: number; deals?: boolean } = {}) =>
  createSellerMcp({
    sellers,
    agents: createSellerAgents({ sellers, commerce: createCommerce({ sellers, now: () => NOW }), siteUrl: SITE }),
    publicUrl: SITE,
    now: () => NOW,
    onError: (error) => logged.push(error),
    ...options,
  });

interface Rpc {
  error?: { code: number; message: string };
  result?: Record<string, unknown> & {
    isError?: boolean;
    content?: Array<{ text: string }>;
    structuredContent?: Record<string, unknown>;
    tools?: Array<{ name: string; inputSchema: { properties: object; required?: string[] }; annotations: { readOnlyHint: boolean } }>;
  };
}

const send = (body: object, headers: Record<string, string> = {}) =>
  mcp(
    new Request(`${SITE}/mcp/sellers`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }),
    }),
  );
/** A client of the current revision. */
async function modern(method: string, params: Record<string, unknown> = {}): Promise<Rpc> {
  const headers = {
    "mcp-protocol-version": VERSION,
    "mcp-method": method,
    ...(typeof params.name === "string" ? { "mcp-name": params.name } : {}),
  };
  return (await (await send({ method, params: { ...params, _meta: META } }, headers)).json()) as Rpc;
}
const call = async (name: string, args: object = {}) => {
  const { result, error } = await modern("tools/call", { name, arguments: args });
  return { ...result, error };
};

describe("the MCP server for buyers", () => {
  it("answers without a token, to clients of old and new revisions, on any page", async () => {
    expect((await modern("server/discover")).result).toMatchObject({
      supportedVersions: [VERSION, "2025-11-25", "2025-06-18"],
      _meta: { "io.modelcontextprotocol/serverInfo": { name: "com.xvois/sellers" } },
    });
    const hello = await send(
      { method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {} } },
      { origin: "https://assistant.example" },
    );
    expect(hello.status).toBe(200);
    expect(hello.headers.get("access-control-allow-origin")).toBe("*");
    expect((await hello.json()) as Rpc).toMatchObject({
      result: { protocolVersion: "2025-06-18", serverInfo: { name: "com.xvois/sellers" } },
    });
    expect(sellerMcpPreflight().headers.get("access-control-allow-headers")).toContain("Mcp-Method");
  });

  it("only offers tools that change nothing while deals are off", async () => {
    const tools = (await modern("tools/list")).result?.tools ?? [];
    expect(tools.map(({ name }) => name)).toEqual(["find_sellers", "ask_seller", "search_offers", "check_availability", "request_quote"]);
    expect(tools.every(({ annotations }) => annotations.readOnlyHint)).toBe(true);
    for (const { name, inputSchema } of tools.slice(1)) {
      expect(inputSchema, name).toMatchObject({ type: "object", additionalProperties: false });
      expect(inputSchema.required, name).toContain("seller");
    }
    // A client refuses a schema that points to something outside of it.
    expect(JSON.stringify(sellerTools(true))).not.toMatch(/\$ref|\$schema/);
    expect(sellerTools(true).map(({ name }) => name)).toEqual(expect.arrayContaining(["price_deal", "request_deal", "get_deal"]));
  });

  it("finds sellers by words, by domain, or all of them", async () => {
    const found = async (query?: string) => {
      const { structuredContent } = await call("find_sellers", query === undefined ? {} : { query });
      return ((structuredContent?.sellers ?? []) as Array<{ domain: string }>).map(({ domain }) => domain);
    };
    expect(await found()).toEqual(["acmemail.example", OTHER_SELLER]);
    expect(await found("https://www.acmemail.example/pricing")).toEqual(["acmemail.example"]);
    expect(await found("nobody.example")).toEqual([]);
    expect(await found("email")).toContain("acmemail.example");
    expect(await found("zebra riding")).toEqual([]);
    expect((await call("find_sellers", { query: "acmemail.example" })).structuredContent).toMatchObject({
      total: 1,
      sellers: [{ a2a: `${SITE}/agents/acmemail.example/a2a`, offers: expect.any(Array) }],
    });
  });

  it("goes from a question to a quote that fits the key of the seller", async () => {
    const asked = await call("ask_seller", { seller: "acmemail.example", question: "Berapa harga paket Start?" });
    expect(asked.content?.[0]?.text).toContain("IDR 99,000");
    expect(asked.structuredContent).toMatchObject({ basis: "owner_approved" });
    const offers = await call("search_offers", { seller: "AcmeMail.example", query: "start" });
    expect(offers.structuredContent).toMatchObject({ offers: [{ id: "offer_start" }] });
    expect(JSON.parse(offers.content?.at(-1)?.text ?? "")).toEqual(offers.structuredContent);
    const quoted = await call("request_quote", { seller: "acmemail.example", offerId: "offer_start" });
    const check = verifyQuote(quoted.structuredContent?.quote, {
      publicKey: key.publicKey,
      now: new Date(NOW),
      expected: { domain: "acmemail.example", offerId: "offer_start" },
    });
    expect(check).toMatchObject({ valid: true });
  });

  it("filters by currency and billing unit without requiring a spending limit", async () => {
    const fields = { currency: "USD", billingUnit: "once" };
    const listings = await Promise.all(["acmemail.example", OTHER_SELLER].map((seller) => call("search_offers", { seller, ...fields })));
    expect(listings[0]?.structuredContent).toMatchObject({ matched: 0, offers: [] });
    expect(listings[1]?.structuredContent).toMatchObject({
      matched: 3,
      offers: expect.arrayContaining([expect.objectContaining({ id: "offer_start" })]),
    });
    expect(listings[1]?.structuredContent?.offers).not.toEqual([]);
    for (const offer of (listings[1]?.structuredContent?.offers ?? []) as unknown[]) {
      expect(offer).toMatchObject({ price: { billingUnit: "once", amount: { currency: "USD" } } });
    }
    expect((await call("search_offers", { seller: OTHER_SELLER, ...fields, billingUnit: "per_month" })).structuredContent).toMatchObject({
      matched: 0,
      offers: [],
    });
    expect((await call("search_offers", { seller: OTHER_SELLER, ...fields, currency: "usd" })).isError).toBe(true);
  });

  it("tells the model what was wrong, and logs nothing for it", async () => {
    for (const [name, args] of [
      ["find_sellers", { query: 1 }],
      ["ask_seller", { question: "How much?" }],
      ["ask_seller", { seller: "acmemail.example" }],
      ["ask_seller", { seller: "nobody.example", question: "How much?" }],
      ["request_quote", { seller: "acmemail.example", offerId: "missing" }],
      ["request_quote", { seller: "acmemail.example", offerId: "offer_start", orderNow: true }],
      // This one has no key, so it signs nothing.
      ["request_quote", { seller: OTHER_SELLER, offerId: "offer_start" }],
    ] as const) {
      const result = await call(name, args);
      expect(result, JSON.stringify(args)).toMatchObject({ isError: true, content: [{ type: "text", text: expect.any(String) }] });
    }
    expect(logged).toEqual([]);
  });

  it.each(["request_deal", "list_sites", "pause_site", "place_order", "__proto__"])("has no tool %s", async (name) => {
    expect((await call(name, { seller: "acmemail.example" })).error).toMatchObject({ code: -32602 });
  });

  it("hides a problem of the server", async () => {
    sellers.live = async () => Promise.reject(new Error("database password"));
    mcp = create();
    const { error } = await call("find_sellers");
    expect(error).toMatchObject({ code: -32603 });
    expect(JSON.stringify(error)).not.toContain("password");
    expect(logged).toHaveLength(1);
  });

  it("limits each address", async () => {
    mcp = create({ perClient: 1 });
    expect((await send({ method: "tools/list" })).status).toBe(200);
    const slowed = await send({ method: "tools/list" });
    expect(slowed.status).toBe(429);
    expect(Number(slowed.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(slowed.headers.get("access-control-allow-origin")).toBe("*");
  });
});
