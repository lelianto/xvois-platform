import { describe, expect, it } from "vitest";
import { OFFERS_SCHEMA_VERSION, parseOffer } from "@xvois/compiler";
import { loadBundleFromFiles } from "../src/index.js";

const NOW = "2026-12-21T00:00:00.000Z";

const OFFER = parseOffer({
  schemaVersion: OFFERS_SCHEMA_VERSION,
  id: "offer_day_pass",
  revision: 1,
  kind: "product",
  title: "Day pass",
  description: "One day at the harbor.",
  price: { priceType: "fixed", billingUnit: "once", amount: { amount: 1000, currency: "USD" }, tax: { treatment: "unknown" } },
  availability: { state: "in_stock", checkedAt: NOW },
  terms: {},
  requestSchema: {},
  source: { adapter: "schema_org", url: "https://shop.example/", sourceKey: "DAY-1" },
  evidence: [{ type: "page", url: "https://shop.example/", locator: "jsonld:Product/offers[0]", note: "Extracted.", observedAt: NOW }],
  confidence: 0.9,
  observedAt: NOW,
  validUntil: "2099-01-01T00:00:00.000Z",
  status: "discovered",
});

function baseFiles(offersJson?: string): Record<string, string> {
  const files: Record<string, string> = {
    "agent-manifest.json": JSON.stringify({
      name: "shop_example",
      front_man: "shop_example_assistant",
      hocon: "shop_example.network.json",
    }),
    "capabilities.json": JSON.stringify({ published: [], heldBack: [] }),
  };
  if (offersJson !== undefined) files["offers.json"] = offersJson;
  return files;
}

describe("bundle offer loading", () => {
  it("loads valid offers from offers.json", () => {
    const loaded = loadBundleFromFiles(baseFiles(JSON.stringify([OFFER])));
    expect(loaded.issues).toEqual([]);
    expect(loaded.offers).toEqual([OFFER]);
  });

  it("loads a bundle without offers.json", () => {
    const loaded = loadBundleFromFiles(baseFiles());
    expect(loaded.issues).toEqual([]);
    expect(loaded.offers).toEqual([]);
  });

  it("reports offers.json that is not an array or holds an invalid offer", () => {
    const notArray = loadBundleFromFiles(baseFiles(JSON.stringify({ id: "offer_day_pass" })));
    expect(notArray.offers).toEqual([]);
    expect(notArray.issues).toContain("offers.json must be an array.");

    const invalid = loadBundleFromFiles(baseFiles(JSON.stringify([{ id: "offer_broken" }])));
    expect(invalid.offers).toEqual([]);
    expect(invalid.issues.some((issue) => issue.startsWith("offers.json: invalid offer"))).toBe(true);
  });

  it("reports offer approvals it cannot read instead of ignoring them", () => {
    const loaded = loadBundleFromFiles({ ...baseFiles(JSON.stringify([OFFER])), "offer-approvals.json": "[{}]" });
    expect(loaded.offerApprovals).toEqual([]);
    expect(loaded.issues.some((issue) => issue.startsWith("offer-approvals.json is invalid"))).toBe(true);
    expect(loadBundleFromFiles(baseFiles()).offerApprovals).toEqual([]);
  });

  it("throws a typed error when offers.json is not valid JSON", () => {
    expect(() => loadBundleFromFiles(baseFiles("{not json"))).toThrow(/offers\.json/i);
  });
});
