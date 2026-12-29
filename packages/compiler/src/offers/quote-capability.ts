import { IR_VERSION, type CapabilityDefinition, type JsonSchema } from "../capability-ir/schema.js";
import type { Offer } from "./schema.js";

const QUOTE_OUTPUT_SCHEMA: JsonSchema = { $ref: "xvois://quote/0.2.0" };

export function quoteCapabilityId(offerId: string): string {
  const raw = `quote_${offerId}`;
  const truncated = raw.slice(0, 64).replace(/_+$/g, "");
  return /^[a-z]/.test(truncated) ? truncated : `quote_${truncated.slice(1)}`.slice(0, 64).replace(/_+$/g, "");
}

/** True when the price needs nothing from the buyer and nothing from the seller. */
export function isDirectlyPriced(offer: Offer): boolean {
  const requestProperties = Object.keys(offer.requestSchema.properties ?? {});
  return offer.price.priceType === "fixed" && requestProperties.length === 0;
}

/**
 * Builds the quote capability for one offer. Fixed offers with no request fields use the
 * deterministic offer_pricer; every other offer delegates to an owner handler.
 */
export function buildQuoteCapability(offer: Offer): CapabilityDefinition {
  const adapter = isDirectlyPriced(offer) ? "offer_pricer" : "owner_handler";
  return {
    irVersion: IR_VERSION,
    id: quoteCapabilityId(offer.id),
    name: `Quote ${offer.title}`,
    description: `Return a price for ${offer.title}.`,
    version: "0.1.0",
    inputSchema: offer.requestSchema,
    outputSchema: QUOTE_OUTPUT_SCHEMA,
    invocation: { kind: "quote", offerId: offer.id },
    preconditions: [`Offer ${offer.id} is enabled and not stale.`],
    permissions: [{ scope: "site:quote", reason: "Return a price for an offer", requiresApproval: false }],
    riskLevel: "low",
    evidence: offer.evidence,
    source: { adapter: offer.source.adapter, url: offer.source.url, note: `Quote capability for ${offer.id}.` },
    confidence: offer.confidence,
    execution: { adapter, params: { offerId: offer.id } },
    verification: {
      strategy: "manual_review",
      description: "Quote totals and signature are checked by the deterministic quote validator.",
    },
    status: "discovered",
  };
}

/** Builds quote capabilities for every enabled offer, sorted by capability id. */
export function buildQuoteCapabilities(offers: readonly Offer[]): CapabilityDefinition[] {
  return offers
    .filter((offer) => offer.status !== "disabled")
    .map(buildQuoteCapability)
    .sort((a, b) => a.id.localeCompare(b.id));
}
