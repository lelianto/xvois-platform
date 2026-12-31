import type { Offer } from "@xvois/compiler";
import { defineA2aAction } from "@xvois/protocol-adapters";
import { createEd25519QuoteSigner, createOfferApproval, priceOffer, signQuote, verifyQuote } from "@xvois/trust";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { offerComparisonPilot } from "../../lib/offer-comparison-pilot";
import { quoteJwks } from "../../lib/quote-jwks";
import { createOfferComparison } from "../../lib/server/offer-comparison";
import { createTestKey } from "../seller-fixture";

const now = Date.parse("2026-12-28T05:00:00.000Z");
const at = new Date(now).toISOString();
const until = "2026-12-29T05:00:00.000Z";
const key = createTestKey();
const keyId = "market-test";
const domains = ["one.example", "two.example", "three.example"];
const description = "1000 email sends";
const request = { emails: 1_201, period: "once" as const, currency: "USD", maxTotal: 2_600 };
const configured = domains.map((domain) => ({
  domain,
  offers: ["firm", "estimate", "over", "different", "wrong_currency", "old"].map((offerId) => ({
    offerId,
    description,
    emailsPerPack: 1_000,
    maxPacks: 2,
  })),
}));

function offer(domain: string, id: string, amount: number, price: Partial<Offer["price"]> = {}, text = description): Offer {
  return {
    schemaVersion: "0.2.0",
    id,
    title: id,
    revision: 1,
    kind: "product",
    description: text,
    price: {
      priceType: "fixed",
      billingUnit: "once",
      tax: { treatment: "included" },
      fees: [],
      amount: { currency: "USD", amount },
      ...price,
    },
    availability: { state: "in_stock", checkedAt: at },
    terms: { notes: [] },
    requestSchema: {},
    source: { adapter: "json_ld", url: `https://${domain}/pricing`, sourceKey: id },
    evidence: [{ type: "page", url: `https://${domain}/pricing`, note: "Published package.", observedAt: at }],
    confidence: 1,
    observedAt: at,
    validUntil: until,
    status: "owner_confirmed",
  };
}

function sellerActions(domain: string, offers: Offer[], issues: Record<string, "changed" | "tampered"> = {}) {
  const quote = vi.fn(async ({ offerId, request: args }: { offerId: string; request: { quantity: number } }) => {
    const picked = offers.find(({ id }) => id === offerId)!;
    const priced =
      issues[offerId] === "changed" ? { ...picked, price: { ...picked.price, amount: { amount: 700, currency: "USD" } } } : picked;
    const siteUrl = `https://${domain}/`;
    const approval = createOfferApproval({
      offer: priced,
      siteUrl,
      owner: "Seller",
      domainVerification: { domain, method: "well-known", tokenHash: "a".repeat(64), verifiedAt: at },
      now: at,
      expiresAt: until,
    });
    const signed = await signQuote(
      priceOffer({ offer: priced, approval, siteUrl, now: at, request: args }),
      createEd25519QuoteSigner(key.privateKey, keyId),
    );
    if (issues[offerId] === "tampered") signed.totals.total.amount += 1;
    return { data: { quote: signed } };
  });
  const actions = [
    defineA2aAction({
      id: "search_offers",
      name: "Search",
      description: "Search",
      tags: [],
      input: z.object({}),
      run: async () => ({ data: { offers } }),
    }),
    defineA2aAction({
      id: "request_quote",
      name: "Quote",
      description: "Quote",
      tags: [],
      input: z.object({ offerId: z.string(), request: z.object({ quantity: z.number() }) }),
      run: quote,
    }),
  ];
  return { quote, actions, getTask: vi.fn(), cancelTask: vi.fn() };
}

describe("the email offer comparison pilot", () => {
  it("asks for the same quotes at different private spending limits", async () => {
    const seller = domains[0]!;
    const actions = sellerActions(seller, [offer(seller, "firm", 900), offer(seller, "over", 1_400)]);
    const compare = createOfferComparison({
      pilot: configured.slice(0, 2),
      agents: {
        actions: async (domain) => (domain === seller ? actions : undefined),
        keys: async (domain) => ({ domain, ...quoteJwks(keyId, key.publicKey) }),
      },
      now: () => now,
    });
    const lower = await compare({ ...request, maxTotal: 1_900 });
    const lowCalls = actions.quote.mock.calls.map(([input]) => input);
    actions.quote.mockClear();
    const higher = await compare({ ...request, maxTotal: 3_000 });
    expect(lowCalls).toEqual(actions.quote.mock.calls.map(([input]) => input));
    expect(lower.firm.map(({ quote }) => quote.offer.id)).toEqual(["firm"]);
    expect(higher.firm.map(({ quote }) => quote.offer.id)).toEqual(["firm", "over"]);
  });

  it("is off for a missing, unbounded, or duplicate seller allowlist", () => {
    expect(offerComparisonPilot(undefined)).toBeUndefined();
    expect(offerComparisonPilot(JSON.stringify(configured.slice(0, 1)))).toBeUndefined();
    expect(offerComparisonPilot(JSON.stringify([configured[0], configured[0]]))).toBeUndefined();
    expect(offerComparisonPilot(JSON.stringify(configured))).toEqual(configured);
  });

  it("compares independently signed firm totals including tax, keeps estimates apart, and reports incomplete coverage", async () => {
    const a = sellerActions(domains[0]!, [
      offer(domains[0]!, "firm", 900),
      offer(domains[0]!, "over", 1_200, { tax: { treatment: "excluded", ratePercent: 10 } }),
      offer(domains[0]!, "estimate", 500, { tax: { treatment: "unknown" } }),
      offer(domains[0]!, "different", 200, { billingUnit: "per_month" }),
      offer(domains[0]!, "wrong_currency", 200, { amount: { amount: 200, currency: "IDR" } }),
      offer(domains[0]!, "old", 200, {}, "500 email sends"),
    ]);
    const b = sellerActions(domains[1]!, [offer(domains[1]!, "firm", 800, { tax: { treatment: "excluded", ratePercent: 10 } })]);
    const actions = vi.fn(async (domain: string) => {
      if (domain === domains[0]) return a;
      if (domain === domains[1]) return b;
      return new Promise<never>(() => {});
    });
    const compare = createOfferComparison({
      pilot: configured,
      agents: { actions, keys: async (domain) => ({ domain, ...quoteJwks(keyId, key.publicKey) }) },
      now: () => now,
      timeoutMs: 30,
    });
    const result = await compare(request);
    expect(result.firm.map(({ domain, quote }) => [domain, quote.totals.total.amount])).toEqual([
      [domains[1], 1_760],
      [domains[0], 1_800],
    ]);
    expect(result.estimates.map(({ quote }) => quote.offer.id)).toEqual(["estimate"]);
    expect(result.coverage).toEqual({ sellers: domains.length, checked: 2, timedOut: 1, unavailable: 0 });
    expect(a.quote.mock.calls.map(([{ offerId }]) => offerId)).toEqual(["firm", "estimate", "over"]);
    for (const item of result.firm) {
      expect(item).toMatchObject({ packs: 2, includedEmails: 2_000 });
      expect(verifyQuote(item.quote, { publicKey: key.publicKey, now: at, expected: { domain: item.domain } }).valid).toBe(true);
    }
  });

  it.each([
    { reason: "the price changes", problem: "changed" as const, clock: now },
    { reason: "the signature is invalid", problem: "tampered" as const, clock: now },
    { reason: "it expires before verification", problem: undefined, clock: Date.parse(until) },
  ])("rejects the quote if $reason", async ({ problem, clock }) => {
    const seller = domains[0]!;
    const actions = sellerActions(seller, [offer(seller, "firm", 500)], problem ? { firm: problem } : {});
    const compare = createOfferComparison({
      pilot: configured.slice(0, 2),
      agents: {
        actions: async (domain) => (domain === seller ? actions : undefined),
        keys: async (domain) => ({ domain, ...quoteJwks(keyId, key.publicKey) }),
      },
      now: () => clock,
    });
    const result = await compare(request);
    expect(actions.quote).toHaveBeenCalledOnce();
    expect(result.firm).toEqual([]);
    expect(result.estimates).toEqual([]);
    expect(result.coverage).toMatchObject({ checked: 0, unavailable: 2 });
  });
});
