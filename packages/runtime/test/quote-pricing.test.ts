import { describe, expect, it } from "vitest";
import { OFFERS_SCHEMA_VERSION, buildQuoteCapability, parseOffer, type Offer } from "@xvois/compiler";
import { createOfferApproval, verifyQuote } from "@xvois/trust";
import { invokeCapability, loadBundleFromFiles } from "../src/index.js";

const NOW = "2026-12-21T00:00:00.000Z";
const SECRET = "runtime-quote-secret";

function makeOffer(overrides: Record<string, unknown> = {}): Offer {
  return parseOffer({
    schemaVersion: OFFERS_SCHEMA_VERSION,
    id: "offer_day_pass",
    revision: 1,
    kind: "product",
    title: "Day pass",
    description: "One day at the harbor.",
    price: {
      priceType: "fixed",
      billingUnit: "once",
      amount: { amount: 500, currency: "USD" },
      tax: { treatment: "excluded", ratePercent: 10 },
    },
    availability: { state: "in_stock", checkedAt: NOW },
    terms: {},
    requestSchema: {},
    source: { adapter: "schema_org", url: "https://shop.example/", sourceKey: "DAY-1" },
    evidence: [{ type: "page", url: "https://shop.example/", locator: "jsonld:Product", note: "Price.", observedAt: NOW }],
    confidence: 0.9,
    observedAt: NOW,
    validUntil: "2099-01-01T00:00:00.000Z",
    status: "discovered",
    ...overrides,
  });
}

function loadBundle(offer: Offer, options: { approved?: boolean; siteUrl?: string | null } = {}) {
  const siteUrl = options.siteUrl === undefined ? "https://shop.example/" : options.siteUrl;
  const capability = buildQuoteCapability(offer);
  const manifest = {
    name: "shop_example",
    front_man: "shop_example_assistant",
    hocon: "shop_example.network.json",
    ...(siteUrl ? { xvois: { site: { url: siteUrl, title: "Shop" } } } : {}),
  };
  const approval = createOfferApproval({
    offer,
    siteUrl: "https://shop.example/",
    owner: "Ada",
    domainVerification: { domain: "shop.example", method: "well-known", tokenHash: "a".repeat(64), verifiedAt: NOW },
    now: NOW,
  });
  const files = {
    ...(options.approved === false ? {} : { "offer-approvals.json": JSON.stringify([{ offerId: offer.id, approval }]) }),
    "agent-manifest.json": JSON.stringify(manifest),
    "capabilities.json": JSON.stringify({ published: [capability], heldBack: [] }),
    "offers.json": JSON.stringify([offer]),
  };
  return loadBundleFromFiles(files);
}

describe("runtime quote pricing", () => {
  it("prices a fixed offer deterministically without a network call and signs it when configured", async () => {
    const offer = makeOffer();
    const bundle = loadBundle(offer);
    const outcome = await invokeCapability({
      bundle,
      capabilityId: "quote_offer_day_pass",
      args: { quantity: 2 },
      grantedScopes: ["site:quote"],
      now: () => NOW,
      quoteSigner: { alg: "hmac-sha256", keyId: "test-key", sign: async () => "unused" },
      quoteSecret: SECRET,
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.quote?.lineItems[0]).toMatchObject({ kind: "item", quantity: 2, amount: { amount: 1000, currency: "USD" } });
    expect(outcome.quote?.totals).toMatchObject({
      subtotal: { amount: 1000, currency: "USD" },
      tax: { amount: 100, currency: "USD" },
      total: { amount: 1100, currency: "USD" },
    });
    expect(outcome.quote?.priceBasis).toBe("firm");
    if (outcome.quote) {
      const verified = verifyQuote(outcome.quote, { now: NOW, publicKeyOrSecret: SECRET });
      expect(verified.valid).toBe(true);
    }
  });

  it("does not add tax when the offer price already includes tax", async () => {
    const offer = makeOffer({
      price: {
        priceType: "fixed",
        billingUnit: "once",
        amount: { amount: 500, currency: "USD" },
        tax: { treatment: "included", ratePercent: 10 },
      },
    });
    const outcome = await invokeCapability({
      bundle: loadBundle(offer),
      capabilityId: "quote_offer_day_pass",
      args: {},
      grantedScopes: ["site:quote"],
      now: () => NOW,
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.quote?.totals.tax).toEqual({ amount: 0, currency: "USD" });
    expect(outcome.quote?.totals.total).toEqual({ amount: 500, currency: "USD" });
  });

  it("gives an unapproved offer only an indicative price", async () => {
    const outcome = await invokeCapability({
      bundle: loadBundle(makeOffer(), { approved: false }),
      capabilityId: "quote_offer_day_pass",
      args: {},
      grantedScopes: ["site:quote"],
      now: () => NOW,
    });
    expect(outcome.quote).toMatchObject({ priceBasis: "indicative", totals: { total: { amount: 550, currency: "USD" } } });
    expect(outcome.quote?.basisReasons.join(" ")).toMatch(/not approved/);
  });

  it("refuses an offer that is sold out, removed, or from another site", async () => {
    const run = async (bundle: ReturnType<typeof loadBundle>) =>
      (
        await invokeCapability({
          bundle,
          capabilityId: "quote_offer_day_pass",
          args: {},
          grantedScopes: ["site:quote"],
          now: () => NOW,
        })
      ).error?.code;
    expect(await run(loadBundle(makeOffer({ availability: { state: "out_of_stock", checkedAt: NOW } })))).toBe("OFFER_INVALID");
    expect(await run({ ...loadBundle(makeOffer()), offers: [] })).toBe("OFFER_INVALID");
    expect(await run(loadBundle(makeOffer(), { siteUrl: "https://other.example/" }))).toBe("QUOTE_OFFER_MISMATCH");
    expect(await run(loadBundle(makeOffer(), { siteUrl: null }))).toBe("QUOTE_OFFER_MISMATCH");
  });

  it("fails when the offer is stale, disabled, or the capability requires an owner handler", async () => {
    const stale = loadBundle(makeOffer({ observedAt: "2019-12-31T00:00:00.000Z", validUntil: "2020-01-01T00:00:00.000Z" }));
    const staleOutcome = await invokeCapability({
      bundle: stale,
      capabilityId: "quote_offer_day_pass",
      args: {},
      grantedScopes: ["site:quote"],
      now: () => NOW,
    });
    expect(staleOutcome.ok).toBe(false);
    expect(staleOutcome.error?.code).toBe("OFFER_STALE");

    const disabled = loadBundle(makeOffer({ status: "disabled" }));
    const disabledOutcome = await invokeCapability({
      bundle: disabled,
      capabilityId: "quote_offer_day_pass",
      args: {},
      grantedScopes: ["site:quote"],
      now: () => NOW,
    });
    expect(disabledOutcome.ok).toBe(false);
    expect(disabledOutcome.error?.code).toBe("OFFER_INVALID");

    const handlerOnlyOffer = makeOffer({
      id: "offer_from",
      price: { priceType: "from", billingUnit: "once", minAmount: { amount: 500, currency: "USD" }, tax: { treatment: "unknown" } },
      requestSchema: {},
    });
    const handlerBundle = loadBundle(handlerOnlyOffer);
    const handlerOutcome = await invokeCapability({
      bundle: handlerBundle,
      capabilityId: "quote_offer_from",
      args: {},
      grantedScopes: ["site:quote"],
      now: () => NOW,
    });
    expect(handlerOutcome.ok).toBe(false);
    expect(handlerOutcome.error?.code).toBe("QUOTE_OFFER_NOT_QUOTABLE");
  });

  it("rejects an invalid quantity argument without pricing", async () => {
    const bundle = loadBundle(makeOffer());
    for (const args of [{ quantity: -1 }, { quantity: 0 }, { quantity: "two" }, { quantity: 1e20 }]) {
      const outcome = await invokeCapability({
        bundle,
        capabilityId: "quote_offer_day_pass",
        args,
        grantedScopes: ["site:quote"],
        now: () => NOW,
      });
      expect(outcome.ok).toBe(false);
      expect(outcome.error?.code).toBe("INVALID_ARGUMENTS");
    }
  });

  it("requires site:quote permission", async () => {
    const outcome = await invokeCapability({
      bundle: loadBundle(makeOffer()),
      capabilityId: "quote_offer_day_pass",
      args: {},
      grantedScopes: ["site:read"],
      now: () => NOW,
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.error?.code).toBe("ACTION_DENIED");
  });
});
