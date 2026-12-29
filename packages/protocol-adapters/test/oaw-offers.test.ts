import { describe, expect, it } from "vitest";
import { buildAgentBundle, OFFERS_SCHEMA_VERSION, parseOffer, type Offer } from "@xvois/compiler";
import { buildOawArtifacts, validateOawArtifacts } from "../src/index.js";

const NOW = "2026-12-21T00:00:00.000Z";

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

function buildFiles(withOffers = true): Record<string, string> {
  const offers = [
    makeOffer("offer_b", { price: { priceType: "quote_only", billingUnit: "once", tax: { treatment: "unknown" } } }),
    makeOffer("offer_a"),
  ];
  const bundle = buildAgentBundle({
    site: { url: "https://shop.example/", title: "Shop" },
    capabilities: [],
    publishable: () => false,
    ...(withOffers ? { offers } : {}),
    generatedAt: NOW,
  });
  return buildOawArtifacts(bundle).files;
}

describe("offers in bundle artifacts", () => {
  it("writes offers.json sorted by id and summarizes them in the manifest", () => {
    const files = buildFiles();
    const written = JSON.parse(files["offers.json"] ?? "null") as Offer[];
    expect(written.map((offer) => offer.id)).toEqual(["offer_a", "offer_b"]);
    expect(written[1]).toMatchObject({ price: { priceType: "quote_only" } });

    const manifest = JSON.parse(files["agent-manifest.json"] ?? "{}") as {
      xvois: { offers: { schemaVersion: string; count: number; ids: string[]; quoteOnly: number } };
    };
    expect(manifest.xvois.offers).toEqual({
      schemaVersion: OFFERS_SCHEMA_VERSION,
      count: 2,
      ids: ["offer_a", "offer_b"],
      quoteOnly: 1,
    });
    expect(validateOawArtifacts(files)).toEqual({ ok: true, issues: [] });
  });

  it("writes an empty offers.json when the site has no offers", () => {
    const files = buildFiles(false);
    expect(JSON.parse(files["offers.json"] ?? "null")).toEqual([]);
    const manifest = JSON.parse(files["agent-manifest.json"] ?? "{}") as {
      xvois: { offers: { count: number; ids: string[] } };
    };
    expect(manifest.xvois.offers).toMatchObject({ count: 0, ids: [] });
    expect(validateOawArtifacts(files).ok).toBe(true);
  });

  it("still accepts a bundle that has no offers.json", () => {
    const files = buildFiles();
    delete files["offers.json"];
    expect(validateOawArtifacts(files)).toEqual({ ok: true, issues: [] });
  });

  it("reports a malformed or invalid offers.json", () => {
    const broken = { ...buildFiles(), "offers.json": "{not json" };
    expect(validateOawArtifacts(broken).issues).toContain("offers.json is not valid JSON.");

    const notArray = { ...buildFiles(), "offers.json": "{}" };
    expect(validateOawArtifacts(notArray).issues).toContain("offers.json must be an array.");

    const invalidOffer = { ...buildFiles(), "offers.json": JSON.stringify([{ id: "offer_x" }]) };
    const check = validateOawArtifacts(invalidOffer);
    expect(check.ok).toBe(false);
    expect(check.issues.some((issue) => issue.startsWith("offers.json: invalid offer"))).toBe(true);
  });
});
