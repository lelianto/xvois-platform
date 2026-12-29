import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildAgentBundle, type FetchLike, type Offer, OFFERS_SCHEMA_VERSION, parseOffer } from "@xvois/compiler";
import { buildOawArtifacts } from "@xvois/protocol-adapters";
import { parseArgs } from "../src/args.js";
import { compileSite } from "../src/pipeline.js";
import { startRuntimeServer } from "../src/serve.js";

const NOW = "2026-12-21T00:00:00.000Z";
const publicResolver = async () => ["93.184.216.34"];

const PAGES: Record<string, string> = {
  "https://shop.example/": `<html><head><title>Harbor Passes</title>
    <script type="application/ld+json">{"@type":"Product","name":"Day pass","sku":"DAY-1","offers":{"@type":"Offer","price":"10","priceCurrency":"USD"}}</script>
    </head><body><h1>Harbor Passes</h1><p>Day passes for the ferry and the museum.</p><a href="/tours">Tours</a><a href="/day">Day pass</a></body></html>`,
  "https://shop.example/day": `<html><head><title>Day Passes</title>
    <script type="application/ld+json">{"@type":"Product","name":"Day pass","sku":"DAY-1","offers":{"@type":"Offer","price":"10","priceCurrency":"USD"}}</script>
    </head><body><h1>Day Passes</h1><p>Buy the same day pass on another page.</p></body></html>`,
  "https://shop.example/tours": `<html><head><title>Guided Tours</title>
    <script type="application/ld+json">{"@type":"Product","name":"Day pass","sku":"DAY-1","offers":{"@type":"Offer","price":"12","priceCurrency":"USD"}}</script>
    </head><body><h1>Guided Tours</h1><p>Guided walks around the old harbor every morning.</p></body></html>`,
};

const fetchImpl: FetchLike = async (url) => ({
  url,
  status: PAGES[url] ? 200 : 404,
  headers: { get: () => "text/html" },
  text: async () => PAGES[url] ?? "",
});

function makeOffer(id: string, overrides: Record<string, unknown> = {}): Offer {
  return parseOffer({
    schemaVersion: OFFERS_SCHEMA_VERSION,
    id,
    revision: 1,
    kind: "product",
    title: `Item ${id}`,
    description: "An item.",
    price: { priceType: "fixed", billingUnit: "once", amount: { amount: 1000, currency: "USD" }, tax: { treatment: "unknown" } },
    availability: { state: "in_stock", checkedAt: NOW },
    terms: {},
    requestSchema: {},
    source: { adapter: "schema_org", url: "https://shop.example/", sourceKey: id },
    evidence: [{ type: "page", url: "https://shop.example/", locator: "jsonld:Product/offers[0]", note: "Extracted.", observedAt: NOW }],
    confidence: 0.9,
    observedAt: NOW,
    validUntil: "2099-01-01T00:00:00.000Z",
    status: "discovered",
    ...overrides,
  });
}

async function writeBundle(offers: Offer[]): Promise<string> {
  const bundle = buildAgentBundle({
    site: { url: "https://shop.example/", title: "Harbor Passes" },
    capabilities: [],
    publishable: () => false,
    offers,
    generatedAt: NOW,
  });
  const files = buildOawArtifacts(bundle).files;
  const directory = await mkdtemp(join(tmpdir(), "xvois-offers-serve-"));
  for (const [relative, content] of Object.entries(files)) {
    const filePath = join(directory, relative);
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, content, "utf8");
  }
  return directory;
}

describe("compile offer options", () => {
  it("parses --offer-ttl and --max-offers with clamps", () => {
    const parsed = parseArgs(["compile", "https://shop.example/", "--offer-ttl", "3600", "--max-offers", "12"]);
    expect(parsed.offerTtlSeconds).toBe(3600);
    expect(parsed.maxOffers).toBe(12);

    const defaults = parseArgs(["compile", "https://shop.example/"]);
    expect(defaults.offerTtlSeconds).toBeUndefined();
    expect(defaults.maxOffers).toBeUndefined();

    expect(parseArgs(["compile", "https://shop.example/", "--offer-ttl", "0"]).offerTtlSeconds).toBe(86_400);
    expect(parseArgs(["compile", "https://shop.example/", "--offer-ttl", "999999999"]).offerTtlSeconds).toBe(315_360_000);
    expect(parseArgs(["compile", "https://shop.example/", "--max-offers", "999999"]).maxOffers).toBe(5000);
    expect(parseArgs(["compile", "https://shop.example/", "--max-offers", "0"]).maxOffers).toBe(500);
  });

  it("writes offers.json and the manifest summary during compile", async () => {
    const result = await compileSite("https://shop.example/", {
      fetchImpl,
      resolver: publicResolver,
      maxPages: 3,
      maxDepth: 1,
      now: NOW,
      offerTtlSeconds: 3600,
    });
    expect(result.artifactCheck).toEqual({ ok: true, issues: [] });
    expect(result.offers.map((offer) => offer.id)).toEqual(["offer_day_1", "offer_day_1_2"]);
    expect(result.offers.map((offer) => offer.price.amount?.amount)).toEqual([1000, 1200]);
    expect(result.offers.every((offer) => offer.validUntil === "2026-12-21T01:00:00.000Z")).toBe(true);

    expect(JSON.parse(result.artifacts["offers.json"] ?? "null")).toEqual(result.offers);
    const manifest = JSON.parse(result.artifacts["agent-manifest.json"] ?? "{}") as {
      xvois: { offers: { schemaVersion: string; count: number; ids: string[]; quoteOnly: number } };
    };
    expect(manifest.xvois.offers).toEqual({
      schemaVersion: OFFERS_SCHEMA_VERSION,
      count: 2,
      ids: ["offer_day_1", "offer_day_1_2"],
      quoteOnly: 0,
    });
    const capabilities = JSON.parse(result.artifacts["capabilities.json"] ?? "{}") as {
      published: Array<{ id: string }>;
      heldBack: Array<{ id: string; invocation?: { kind: string; offerId?: string } }>;
    };
    expect(capabilities.published.map((capability) => capability.id)).not.toContain("quote_offer_day_1");
    expect(capabilities.heldBack.find((capability) => capability.id === "quote_offer_day_1")?.invocation).toEqual({
      kind: "quote",
      offerId: "offer_day_1",
    });
    expect(capabilities.heldBack.some((capability) => capability.id === "quote_offer_day_1_2")).toBe(true);
  });

  it("caps offers per site, keeping the highest confidence first", async () => {
    const capped = await compileSite("https://shop.example/", {
      fetchImpl,
      resolver: publicResolver,
      maxPages: 3,
      maxDepth: 1,
      now: NOW,
      maxOffers: 1,
    });
    expect(capped.offers.map((offer) => offer.id)).toEqual(["offer_day_1"]);
    expect(capped.offers[0]?.price.amount?.amount).toBe(1000);
  });
});

describe("serve offers endpoint", () => {
  it("exposes current, enabled offers with only public fields", async () => {
    const directory = await writeBundle([
      makeOffer("offer_alpha"),
      makeOffer("offer_beta", { status: "disabled" }),
      makeOffer("offer_expired", { observedAt: "2019-12-31T00:00:00.000Z", validUntil: "2020-01-01T00:00:00.000Z" }),
    ]);
    const runtime = await startRuntimeServer(directory, { port: 0, log: () => {} });
    try {
      const base = runtime.url.replace(/\/$/, "");
      const response = await fetch(`${base}/.well-known/xvois-offers.json`);
      expect(response.status).toBe(200);
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
      const body = (await response.json()) as {
        schemaVersion: string;
        site: { url: string; title: string };
        offers: Array<Record<string, unknown>>;
      };
      expect(body.schemaVersion).toBe(OFFERS_SCHEMA_VERSION);
      expect(body.site).toEqual({ url: "https://shop.example/", title: "Harbor Passes" });
      expect(body.offers.map((offer) => offer.id)).toEqual(["offer_alpha"]);
      expect(Object.keys(body.offers[0] ?? {}).sort()).toEqual(["availability", "id", "observedAt", "price", "title", "validUntil"]);
      expect(body.offers[0]).toMatchObject({ id: "offer_alpha", title: "Item offer_alpha" });

      const rawBundleFile = await fetch(`${base}/bundle/offers.json`);
      expect(rawBundleFile.status).toBe(200);
      expect(((await rawBundleFile.json()) as Offer[]).map((offer) => offer.id)).toEqual(["offer_alpha", "offer_beta", "offer_expired"]);
    } finally {
      await runtime.close();
      await rm(directory, { recursive: true, force: true });
    }
  });
});
