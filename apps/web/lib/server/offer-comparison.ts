import { isDirectlyPriced, offerSchema } from "@xvois/compiler";
import type { A2aAction } from "@xvois/protocol-adapters";
import { hashQuoteRequest, offerFingerprint, quoteSchema, verifyQuote } from "@xvois/trust";
import { z } from "zod";
import { emailPackCondition, type ComparedOffer, type OfferComparisonRequest, type OfferComparisonResult } from "../offer-comparison";
import type { OfferComparisonPilot as Pilot } from "../offer-comparison-pilot";
import type { SellerAgents } from "./agents";
import { comparisonPeer } from "./comparison-peer";

export const comparisonRequest = z.strictObject({
  emails: z.number().int().min(1).max(100_000_000),
  period: z.enum(["once", "per_month"]),
  currency: z.string().regex(/^[A-Z]{3}$/),
  maxTotal: z.number().int().min(1).max(1_000_000_000),
});

const catalog = z.object({ offers: z.array(offerSchema) });
const signingKeys = z.object({
  verification: z.literal("xvois").optional(),
  keys: z.array(z.object({ keyId: z.string(), publicKey: z.string() })),
});

type Outcome = { status: "checked" | "timedOut" | "unavailable"; offers: ComparedOffer[] };

async function ask(action: A2aAction, fields: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
  const response = await action.run(fields, { messageId: crypto.randomUUID(), header: () => undefined, signal });
  return "data" in response ? response.data : undefined;
}

export function createOfferComparison({
  pilot,
  agents,
  now = Date.now,
  timeoutMs = 4_000,
  connectPeer = comparisonPeer,
}: {
  pilot: Pilot;
  agents: Pick<SellerAgents, "actions" | "keys"> & Partial<Pick<SellerAgents, "comparison">>;
  now?: () => number;
  timeoutMs?: number;
  connectPeer?: typeof comparisonPeer;
}): (input: OfferComparisonRequest) => Promise<OfferComparisonResult> {
  async function connectHosted(seller: Pilot[number], signal: AbortSignal) {
    const actions = await agents.actions(seller.domain, "page");
    const search = actions?.actions.find(({ id }) => id === "search_offers");
    const quoteAction = actions?.actions.find(({ id }) => id === "request_quote");
    if (!search || !quoteAction) return undefined;
    return {
      search: (fields: Record<string, unknown>) => ask(search, fields, signal),
      quote: (fields: Record<string, unknown>) => ask(quoteAction, fields, signal),
      keys: () => agents.keys(seller.domain),
    };
  }
  async function compareSeller(seller: Pilot[number], input: OfferComparisonRequest, signal: AbortSignal): Promise<Outcome> {
    const peer = seller.remote ? await connectPeer(seller.domain, signal) : await connectHosted(seller, signal);
    if (!peer) return { status: "unavailable", offers: [] };
    signal.throwIfAborted();
    const packages = seller.ownerApproved ? ((await agents.comparison?.(seller.domain)) ?? []) : seller.offers;
    if (!packages.length) return { status: "checked", offers: [] };
    const offerIds = packages.map(({ offerId }) => offerId);
    const { offers } = catalog.parse(await peer.search({ billingUnit: input.period, offerIds, limit: offerIds.length }));
    const preliminary = packages.flatMap((config) => {
      const offer = offers.find(({ id }) => id === config.offerId);
      const packs = Math.ceil(input.emails / config.emailsPerPack);
      // Match the actual package the seller opted in to. A description change can change what the buyer gets at the same price.
      if (
        !offer ||
        !isDirectlyPriced(offer) ||
        offer.price.billingUnit !== input.period ||
        offer.price.amount?.currency !== input.currency ||
        offer.description !== config.description ||
        packs > config.maxPacks
      )
        return [];
      return [{ offer, packs, includedEmails: config.emailsPerPack * packs }];
    });
    if (preliminary.length === 0) return { status: "checked", offers: [] };
    signal.throwIfAborted();
    const { keys, verification } = signingKeys.parse(await peer.keys());
    const keyUrl = verification === "xvois" ? `/agents/${seller.domain}/keys.json` : `https://${seller.domain}/.well-known/xvois-keys.json`;
    const quotes = await Promise.allSettled(
      preliminary.map(async ({ offer, packs, includedEmails }) => {
        signal.throwIfAborted();
        const args = { quantity: packs };
        const body = z.object({ quote: quoteSchema }).parse(await peer.quote({ offerId: offer.id, request: args }));
        const publicKey = keys.find(({ keyId }) => keyId === body.quote.signature.keyId)?.publicKey;
        const checked =
          publicKey &&
          verifyQuote(body.quote, {
            now: new Date(now()),
            publicKey,
            expected: {
              domain: seller.domain,
              offerId: offer.id,
              revision: offer.revision,
              fingerprint: offerFingerprint(offer),
              requestHash: hashQuoteRequest(args),
            },
          });
        if (!checked || !checked.valid || !checked.quote?.merchant.verified) throw new Error("The seller's quote could not be verified.");
        const quote = checked.quote;
        if (seller.ownerApproved && !quote.conditions.includes(emailPackCondition(includedEmails / packs))) {
          throw new Error("The quote does not confirm this package size.");
        }
        if (quote.totals.total.currency !== input.currency || quote.totals.total.amount > input.maxTotal) return undefined;
        return { domain: seller.domain, title: offer.title, source: offer.source.url, keyUrl, packs, includedEmails, quote };
      }),
    );
    return {
      status: quotes.some(({ status }) => status === "rejected") ? "unavailable" : "checked",
      offers: quotes.flatMap((result) => (result.status === "fulfilled" && result.value ? [result.value] : [])),
    };
  }

  async function withinDeadline(seller: Pilot[number], input: OfferComparisonRequest): Promise<Outcome> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<Outcome>((resolve) => {
      timer = setTimeout(() => {
        resolve({ status: "timedOut", offers: [] });
        controller.abort();
      }, timeoutMs);
    });
    try {
      return await Promise.race([compareSeller(seller, input, controller.signal), deadline]);
    } catch {
      return { status: "unavailable", offers: [] };
    } finally {
      clearTimeout(timer);
    }
  }

  return async (input) => {
    const sellers = await Promise.all(pilot.map((seller) => withinDeadline(seller, input)));
    const at = now();
    const offers = sellers.flatMap((seller) => seller.offers).filter(({ quote }) => Date.parse(quote.validUntil) > at);
    return {
      firm: offers
        .filter(({ quote }) => quote.priceBasis === "firm")
        .sort((a, b) => a.quote.totals.total.amount - b.quote.totals.total.amount || a.domain.localeCompare(b.domain)),
      estimates: offers.filter(({ quote }) => quote.priceBasis === "indicative"),
      coverage: {
        sellers: pilot.length,
        checked: sellers.filter(({ status }) => status === "checked").length,
        timedOut: sellers.filter(({ status }) => status === "timedOut").length,
        unavailable: sellers.filter(({ status }) => status === "unavailable").length,
      },
    };
  };
}
