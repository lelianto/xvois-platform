import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { buildAgentBundle, buildQuoteCapabilities, OFFERS_SCHEMA_VERSION, parseOffer, type Offer } from "@xvois/compiler";
import { buildOawArtifacts } from "@xvois/protocol-adapters";
import { createOfferApproval, hashVerificationToken, parseQuote, verifyQuote } from "@xvois/trust";
import { startControlServer, type ControlServer } from "../src/index.js";

const NOW = "2026-12-21T00:00:00.000Z";
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
});

function makeOffer(overrides: Record<string, unknown> = {}): Offer {
  return parseOffer({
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
    evidence: [{ type: "page", url: "https://shop.example/", locator: "jsonld:Product", note: "Price.", observedAt: NOW }],
    confidence: 0.9,
    observedAt: NOW,
    validUntil: "2026-12-22T00:00:00.000Z",
    status: "owner_confirmed",
    ...overrides,
  });
}

const DOMAIN_TOKEN = "domain-token-0123456789";

function bundleFiles(offer: Offer, siteUrl = "https://shop.example/"): Record<string, string> {
  const quoteCapability = buildQuoteCapabilities([offer])[0];
  const bundle = buildAgentBundle({
    site: { url: siteUrl, title: "Harbor Shop" },
    capabilities: quoteCapability ? [quoteCapability] : [],
    publishable: (capability) => capability.invocation.kind === "quote",
    offers: [offer],
    generatedAt: NOW,
  });
  return buildOawArtifacts(bundle).files;
}

function approvedBundleFiles(offer: Offer): Record<string, string> {
  const approval = createOfferApproval({
    offer,
    siteUrl: "https://shop.example/",
    owner: "Ada",
    domainVerification: {
      domain: "shop.example",
      method: "well-known",
      tokenHash: hashVerificationToken(DOMAIN_TOKEN),
      verifiedAt: NOW,
    },
    now: NOW,
  });
  return { ...bundleFiles(offer), "offer-approvals.json": JSON.stringify([{ offerId: offer.id, approval }]) };
}

async function setup(
  clock: { now: string },
  options: {
    handlerTransport?: Parameters<typeof startControlServer>[0]["handlerTransport"];
    fetchText?: Parameters<typeof startControlServer>[0]["fetchText"];
  } = {},
): Promise<{ server: ControlServer; base: string; ownerToken: string; agentToken: string; dataDir: string }> {
  const dataDir = mkdtempSync(join(tmpdir(), "xvois-control-quotes-"));
  dirs.push(dataDir);
  const server = await startControlServer({ dataDir, port: 0, domainToken: () => DOMAIN_TOKEN, now: () => clock.now, ...options });
  const boot = server.controlPlane.bootstrapWorkspace("Quote test");
  return { server, base: server.url.replace(/\/$/, ""), ownerToken: boot.ownerToken, agentToken: boot.agentToken, dataDir };
}

async function jsonRequest(
  url: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const response = await fetch(url, {
    method: options.method ?? "GET",
    headers: {
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  return { status: response.status, payload: (await response.json()) as Record<string, unknown> };
}

describe("control plane quote endpoint", () => {
  it("issues a signed quote for the agent token, stores it, and returns the snapshot", async () => {
    const clock = { now: NOW };
    const harness = await setup(clock);
    const files = bundleFiles(makeOffer());
    try {
      const installed = await jsonRequest(`${harness.base}/api/bundles`, {
        method: "POST",
        token: harness.ownerToken,
        body: { files },
      });
      expect(installed.status).toBe(200);

      const issued = await jsonRequest(`${harness.base}/api/quotes`, {
        method: "POST",
        token: harness.agentToken,
        body: { offerId: "offer_day_pass", request: {} },
      });
      expect(issued.status).toBe(200);
      const quote = parseQuote(issued.payload);
      expect(quote.offer.id).toBe("offer_day_pass");
      expect(quote.priceBasis).toBe("indicative");
      expect(quote.basisReasons).toHaveLength(2);
      expect(quote.totals.total).toEqual({ amount: 1000, currency: "USD" });
      expect(quote.signature.alg).toBe("hmac-sha256");

      const state = JSON.parse(readFileSync(join(harness.dataDir, "control-plane-keys.json"), "utf8")) as {
        workspaces: Record<string, { signingSecret: string }>;
      };
      const secret = Object.values(state.workspaces)[0]?.signingSecret ?? "";
      expect(verifyQuote(quote, { now: clock.now, publicKeyOrSecret: secret }).valid).toBe(true);

      const fetched = await jsonRequest(`${harness.base}/api/quotes/${quote.quoteId}`, { token: harness.agentToken });
      expect(fetched.status).toBe(200);
      expect(fetched.payload).toEqual(quote);

      const expired = await jsonRequest(`${harness.base}/api/quotes`, {
        method: "POST",
        token: harness.agentToken,
        body: { offerId: "offer_missing", request: {} },
      });
      expect(expired.status).toBe(400);
      expect(expired.payload.error).toBe("OFFER_INVALID");
    } finally {
      await harness.server.close();
    }
  });

  it("gives a firm quote only for an approved offer on a domain this workspace verified", async () => {
    const harness = await setup(
      { now: NOW },
      {
        fetchText: async () => ({ status: 200, text: `xvois-domain-verification=${DOMAIN_TOKEN}` }),
      },
    );
    const { price, ...rest } = makeOffer();
    const offer = makeOffer({ ...rest, price: { ...price, tax: { treatment: "included" } } });
    const quote = async () =>
      (
        await jsonRequest(`${harness.base}/api/quotes`, {
          method: "POST",
          token: harness.agentToken,
          body: { offerId: "offer_day_pass", request: {} },
        })
      ).payload;
    try {
      await jsonRequest(`${harness.base}/api/bundles`, {
        method: "POST",
        token: harness.ownerToken,
        body: { files: approvedBundleFiles(offer) },
      });
      expect(await quote()).toMatchObject({ priceBasis: "indicative", merchant: { verified: false } });

      const domain = await jsonRequest(`${harness.base}/api/domains/verify`, {
        method: "POST",
        token: harness.ownerToken,
        body: { siteUrl: "https://shop.example/", token: DOMAIN_TOKEN, method: "well-known" },
      });
      expect(domain.status).toBe(200);
      expect(await quote()).toMatchObject({ priceBasis: "firm", basisReasons: [], merchant: { verified: true } });
    } finally {
      await harness.server.close();
    }
  });

  it("does not quote what the newest bundle of a site no longer offers", async () => {
    const harness = await setup({ now: NOW });
    const install = (files: Record<string, string>) =>
      jsonRequest(`${harness.base}/api/bundles`, { method: "POST", token: harness.ownerToken, body: { files } });
    const quote = (offerId: string) =>
      jsonRequest(`${harness.base}/api/quotes`, { method: "POST", token: harness.agentToken, body: { offerId, request: {} } });
    const otherSite = { source: { adapter: "schema_org", url: "https://tea.example/", sourceKey: "TEA" } };
    try {
      await install(bundleFiles(makeOffer()));
      await install(bundleFiles(makeOffer({ id: "offer_tea", ...otherSite }), "https://tea.example/"));
      expect((await quote("offer_day_pass")).status).toBe(200);
      expect((await quote("offer_tea")).status).toBe(200);

      await install(bundleFiles(makeOffer({ id: "offer_night_pass" })));
      expect((await quote("offer_day_pass")).payload.error).toBe("OFFER_INVALID");
      expect((await quote("offer_night_pass")).status).toBe(200);
      expect((await quote("offer_tea")).status).toBe(200);

      await install(bundleFiles(makeOffer({ id: "offer_night_pass", ...otherSite }), "https://tea.example/"));
      expect((await quote("offer_night_pass")).payload.error).toBe("OFFER_DUPLICATE_ID");
    } finally {
      await harness.server.close();
    }
  });

  it("validates quote request arguments against the offer schema", async () => {
    const clock = { now: NOW };
    const harness = await setup(clock);
    const offer = makeOffer({ requestSchema: { type: "object", properties: {}, additionalProperties: false } });
    try {
      await jsonRequest(`${harness.base}/api/bundles`, { method: "POST", token: harness.ownerToken, body: { files: bundleFiles(offer) } });
      const invalid = await jsonRequest(`${harness.base}/api/quotes`, {
        method: "POST",
        token: harness.agentToken,
        body: { offerId: "offer_day_pass", request: { unexpected: true } },
      });
      expect(invalid.status).toBe(400);
      expect(invalid.payload.error).toBe("QUOTE_REQUEST_INVALID");

      const valid = await jsonRequest(`${harness.base}/api/quotes`, {
        method: "POST",
        token: harness.agentToken,
        body: { offerId: "offer_day_pass", request: {} },
      });
      expect(valid.status).toBe(200);
    } finally {
      await harness.server.close();
    }
  });

  it("persists quote pruning and rejects unsafe quantities", async () => {
    const clock = { now: NOW };
    const harness = await setup(clock);
    const freshOffer = makeOffer({ validUntil: "2026-12-21T00:10:00.000Z" });
    try {
      await jsonRequest(`${harness.base}/api/bundles`, {
        method: "POST",
        token: harness.ownerToken,
        body: { files: bundleFiles(freshOffer) },
      });

      const huge = await jsonRequest(`${harness.base}/api/quotes`, {
        method: "POST",
        token: harness.agentToken,
        body: { offerId: "offer_day_pass", request: { quantity: 1e20 } },
      });
      expect(huge.status).toBe(400);
      expect(huge.payload.error).toBe("INVALID_ARGUMENTS");

      const issued = await jsonRequest(`${harness.base}/api/quotes`, {
        method: "POST",
        token: harness.agentToken,
        body: { offerId: "offer_day_pass", request: {} },
      });
      expect(issued.status).toBe(200);
      const quoteId = issued.payload.quoteId as string;

      clock.now = "2026-12-21T01:15:00.000Z";
      const pruned = await jsonRequest(`${harness.base}/api/quotes/${quoteId}`, { token: harness.agentToken });
      expect(pruned.status).toBe(404);
      const db = new DatabaseSync(join(harness.dataDir, "control-plane.db"), { readOnly: true });
      const persisted = db.prepare("SELECT key FROM records WHERE collection = 'quotes'").all();
      db.close();
      expect(persisted).toEqual([]);
    } finally {
      await harness.server.close();
    }
  });

  it("isolates stored quotes between workspaces and requires authentication", async () => {
    const clock = { now: NOW };
    const harness = await setup(clock);
    const otherDataDir = mkdtempSync(join(tmpdir(), "xvois-control-quotes-other-"));
    dirs.push(otherDataDir);
    const otherServer = await startControlServer({ dataDir: otherDataDir, port: 0, domainToken: () => DOMAIN_TOKEN, now: () => clock.now });
    const otherBoot = otherServer.controlPlane.bootstrapWorkspace("Other workspace");
    try {
      await jsonRequest(`${harness.base}/api/bundles`, {
        method: "POST",
        token: harness.ownerToken,
        body: { files: bundleFiles(makeOffer()) },
      });
      const unauth = await jsonRequest(`${harness.base}/api/quotes`, {
        method: "POST",
        body: { offerId: "offer_day_pass", request: {} },
      });
      expect(unauth.status).toBe(401);

      const issued = await jsonRequest(`${harness.base}/api/quotes`, {
        method: "POST",
        token: harness.agentToken,
        body: { offerId: "offer_day_pass", request: {} },
      });
      expect(issued.status).toBe(200);
      const quoteId = issued.payload.quoteId as string;

      const other = await jsonRequest(`${otherServer.url.replace(/\/$/, "")}/api/quotes/${quoteId}`, {
        token: otherBoot.agentToken,
      });
      expect(other.status).toBe(404);
      expect(other.payload.error).toBe("NOT_FOUND");
    } finally {
      await otherServer.close();
      await harness.server.close();
    }
  });

  it("rejects a disabled offer and a non-fixed offer that needs an owner handler", async () => {
    const clock = { now: NOW };
    const harness = await setup(clock);
    const fromOffer = makeOffer({
      id: "offer_from",
      price: { priceType: "from", billingUnit: "once", minAmount: { amount: 500, currency: "USD" }, tax: { treatment: "unknown" } },
    });
    const disabledOffer = makeOffer({ id: "offer_disabled", status: "disabled" });
    try {
      await jsonRequest(`${harness.base}/api/bundles`, {
        method: "POST",
        token: harness.ownerToken,
        body: { files: bundleFiles(fromOffer) },
      });
      const nonFixed = await jsonRequest(`${harness.base}/api/quotes`, {
        method: "POST",
        token: harness.agentToken,
        body: { offerId: "offer_from", request: {} },
      });
      expect(nonFixed.status).toBe(422);
      expect(nonFixed.payload.error).toBe("QUOTE_OFFER_NOT_QUOTABLE");

      await jsonRequest(`${harness.base}/api/bundles`, {
        method: "POST",
        token: harness.ownerToken,
        body: { files: bundleFiles(disabledOffer) },
      });
      const disabled = await jsonRequest(`${harness.base}/api/quotes`, {
        method: "POST",
        token: harness.agentToken,
        body: { offerId: "offer_disabled", request: {} },
      });
      expect(disabled.status).toBe(400);
      expect(disabled.payload.error).toBe("OFFER_INVALID");
    } finally {
      await harness.server.close();
    }
  });

  it("executes an owner handler for a non-fixed quote and validates its draft", async () => {
    const clock = { now: NOW };
    const handlerCalls: Array<{ url: string; body?: string; headers: Record<string, string> }> = [];
    const harness = await setup(clock, {
      fetchText: async (url) =>
        url.includes("shop.example")
          ? { status: 200, text: "xvois-domain-verification=domain-token-0123456789" }
          : { status: 404, text: "" },
      handlerTransport: async (request) => {
        handlerCalls.push({ url: request.url, ...(request.body ? { body: request.body } : {}), headers: request.headers });
        return {
          status: 200,
          contentType: "application/json",
          headers: {},
          body: JSON.stringify({
            priceBasis: "firm",
            lineItems: [
              {
                id: "item_1",
                label: "Custom legal review",
                kind: "item",
                quantity: 2,
                unitAmount: { amount: 60000, currency: "USD" },
                amount: { amount: 120000, currency: "USD" },
              },
            ],
            totals: {
              subtotal: { amount: 120000, currency: "USD" },
              discount: { amount: 0, currency: "USD" },
              tax: { amount: 0, currency: "USD" },
              fees: { amount: 0, currency: "USD" },
              shipping: { amount: 0, currency: "USD" },
              total: { amount: 120000, currency: "USD" },
            },
            terms: { cancellation: "Handler cancellation terms.", notes: [] },
            conditions: ["Handled by owner pricing."],
          }),
        };
      },
    });
    const offer = makeOffer({
      id: "offer_from",
      price: { priceType: "from", billingUnit: "once", minAmount: { amount: 50000, currency: "USD" }, tax: { treatment: "unknown" } },
      requestSchema: {
        type: "object",
        properties: { guests: { type: "integer" } },
        required: ["guests"],
        additionalProperties: false,
      },
    });
    try {
      await jsonRequest(`${harness.base}/api/bundles`, { method: "POST", token: harness.ownerToken, body: { files: bundleFiles(offer) } });
      const domain = await jsonRequest(`${harness.base}/api/domains/verify`, {
        method: "POST",
        token: harness.ownerToken,
        body: { siteUrl: "https://shop.example/", token: "domain-token-0123456789", method: "well-known" },
      });
      expect(domain.status).toBe(200);
      const handler = await jsonRequest(`${harness.base}/api/handlers`, {
        method: "POST",
        token: harness.ownerToken,
        body: { capabilityId: "quote_offer_from", url: "https://shop.example/quote", method: "POST", owner: "Ada" },
      });
      expect(handler.status).toBe(200);

      const invalid = await jsonRequest(`${harness.base}/api/quotes`, {
        method: "POST",
        token: harness.agentToken,
        body: { offerId: "offer_from", request: { guests: "two" } },
      });
      expect(invalid.status).toBe(400);
      expect(invalid.payload.error).toBe("QUOTE_REQUEST_INVALID");
      expect(handlerCalls).toHaveLength(0);

      const issued = await jsonRequest(`${harness.base}/api/quotes`, {
        method: "POST",
        token: harness.agentToken,
        body: { offerId: "offer_from", request: { guests: 2 } },
      });
      expect(issued.status).toBe(200);
      const quote = parseQuote(issued.payload);
      expect(quote.priceBasis).toBe("indicative");
      expect(quote.basisReasons.join(" ")).toMatch(/seller's own service/);
      expect(quote.lineItems[0]?.billingUnit).toBe("once");
      expect(quote.totals.total).toEqual({ amount: 120000, currency: "USD" });
      expect(quote.request.args).toEqual({ guests: 2 });
      expect(quote.conditions).toEqual(["Handled by owner pricing."]);
      expect(handlerCalls).toHaveLength(1);
      expect(handlerCalls[0]?.url).toBe("https://shop.example/quote");
      expect(JSON.parse(handlerCalls[0]?.body ?? "{}")).toMatchObject({ arguments: { guests: 2 }, capabilityId: "quote_offer_from" });
      const state = JSON.parse(readFileSync(join(harness.dataDir, "control-plane-keys.json"), "utf8")) as {
        workspaces: Record<string, { signingSecret: string }>;
      };
      const secret = Object.values(state.workspaces)[0]?.signingSecret ?? "";
      expect(verifyQuote(quote, { now: NOW, publicKeyOrSecret: secret }).valid).toBe(true);

      // The owner approved the handler for the old request shape, so a new shape must not reach it.
      const changed = makeOffer({
        ...offer,
        requestSchema: { ...offer.requestSchema, properties: { guests: { type: "integer" }, email: { type: "string" } } },
      });
      await jsonRequest(`${harness.base}/api/bundles`, {
        method: "POST",
        token: harness.ownerToken,
        body: { files: bundleFiles(changed) },
      });
      const unapproved = await jsonRequest(`${harness.base}/api/quotes`, {
        method: "POST",
        token: harness.agentToken,
        body: { offerId: "offer_from", request: { guests: 2 } },
      });
      expect(unapproved.payload.error).toBe("OWNER_APPROVAL_INVALID");
      expect(handlerCalls).toHaveLength(1);
    } finally {
      await harness.server.close();
    }
  });

  it("rejects stale offers and prunes stored expired quotes after one hour", async () => {
    const clock = { now: "2026-12-22T00:00:01.000Z" };
    const harness = await setup(clock);
    const files = bundleFiles(makeOffer());
    try {
      await jsonRequest(`${harness.base}/api/bundles`, { method: "POST", token: harness.ownerToken, body: { files } });
      const stale = await jsonRequest(`${harness.base}/api/quotes`, {
        method: "POST",
        token: harness.agentToken,
        body: { offerId: "offer_day_pass", request: {} },
      });
      expect(stale.status).toBe(400);
      expect(stale.payload.error).toBe("OFFER_STALE");

      clock.now = NOW;
      const freshOffer = makeOffer({ validUntil: "2026-12-21T00:10:00.000Z" });
      const freshFiles = bundleFiles(freshOffer);
      await jsonRequest(`${harness.base}/api/bundles`, { method: "POST", token: harness.ownerToken, body: { files: freshFiles } });
      const issued = await jsonRequest(`${harness.base}/api/quotes`, {
        method: "POST",
        token: harness.agentToken,
        body: { offerId: "offer_day_pass", request: {} },
      });
      expect(issued.status).toBe(200);
      const quoteId = issued.payload.quoteId as string;

      clock.now = "2026-12-21T00:30:00.000Z";
      const kept = await jsonRequest(`${harness.base}/api/quotes/${quoteId}`, { token: harness.agentToken });
      expect(kept.status).toBe(200);

      clock.now = "2026-12-21T01:15:00.000Z";
      const pruned = await jsonRequest(`${harness.base}/api/quotes/${quoteId}`, { token: harness.agentToken });
      expect(pruned.status).toBe(404);
      expect(pruned.payload.error).toBe("NOT_FOUND");
    } finally {
      await harness.server.close();
    }
  });
});
