import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { isDirectlyPriced, type Money, type Offer } from "@xvois/compiler";
import { XvoisError } from "@xvois/shared";
import { canonicalStringify } from "./consent.js";
import { offerFingerprint } from "./offers.js";
import {
  checkApprovalScope,
  createApprovalRecord,
  parseSiteDomain,
  type ApprovalRecordInput,
  type OwnerApproval,
  type OwnerApprovalCheck,
} from "./ownership.js";
import { signQuote, type QuoteSigner } from "./quote-signing.js";
import { clampQuoteTtlSeconds, hashQuoteRequest, QUOTE_SCHEMA_VERSION, type Quote, type QuoteLineItem } from "./quotes.js";
import { validateArguments } from "./validation.js";

const MAX_QUANTITY = 1_000_000;
const ISSUER_NAME = "XVOIS";
/** Key id of a quote that has no signature yet. `signQuote` replaces it. */
const UNSIGNED_KEY_ID = "unsigned";

export interface IssueQuoteInput {
  /** Taken from the newest bundle only. */
  offer: Offer;
  request: unknown;
  siteUrl: string;
  /** Holds the offer id in `capabilityId` and `offerFingerprint` in `capabilityFingerprint`. */
  approval?: OwnerApproval;
  now: string;
  ttlSeconds?: number;
  workspaceId?: string;
  /** Allowed by the seller for this request. The caller checks that. In hundredths of a percent, above 0 and below 10,000. */
  discount?: { label: string; bps: number };
  /** What the buyer agrees to in return, in plain sentences. */
  conditions?: readonly string[];
}

export interface CreateOfferApprovalInput extends ApprovalRecordInput {
  offer: Offer;
}

/** Records that the owner of a verified domain stands behind the price of one offer. */
export function createOfferApproval({ offer, ...input }: CreateOfferApprovalInput): OwnerApproval {
  return createApprovalRecord({ id: offer.id, version: String(offer.revision), fingerprint: offerFingerprint(offer) }, input);
}

export function verifyOfferApproval(
  offer: Offer,
  approval: OwnerApproval | undefined,
  options: { siteUrl: string; now: string },
): OwnerApprovalCheck {
  if (!approval) return { valid: false, reasons: ["The seller has not approved this offer."] };
  const reasons: string[] = [];
  if (approval.capabilityId !== offer.id) reasons.push("The approval is for another offer.");
  if (approval.capabilityFingerprint !== offerFingerprint(offer)) reasons.push("The offer changed after the seller approved it.");
  reasons.push(...checkApprovalScope(approval, options));
  return { valid: reasons.length === 0, reasons };
}

/** The stored form of an `OwnerApproval`. */
export const approvalRecordSchema = z.object({
  capabilityId: z.string().min(1),
  capabilityVersion: z.string(),
  capabilityFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  domain: z.string().min(1),
  owner: z.string().min(1),
  approvedAt: z.string().datetime(),
  expiresAt: z.string().datetime().optional(),
  requiresApproval: z.boolean(),
  note: z.string().optional(),
});

const offerApprovalsSchema = z.array(z.object({ offerId: z.string().min(1), approval: approvalRecordSchema }));
export type OfferApprovalEntry = z.infer<typeof offerApprovalsSchema>[number];

/** Reads the content of `offer-approvals.json`. */
export function parseOfferApprovals(input: unknown): OfferApprovalEntry[] {
  const parsed = offerApprovalsSchema.safeParse(input);
  if (!parsed.success) {
    const detail = parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ");
    throw new XvoisError("VALIDATION_FAILED", `offer-approvals.json is invalid: ${detail}`);
  }
  for (const { offerId, approval } of parsed.data) {
    if (offerId !== approval.capabilityId) {
      throw new XvoisError(
        "VALIDATION_FAILED",
        `offer-approvals.json is invalid: the approval under ${offerId} is for ${approval.capabilityId}.`,
      );
    }
  }
  return parsed.data;
}

type QuoteBase = Omit<Quote, "signature" | "priceBasis" | "basisReasons" | "lineItems" | "totals">;

export interface PreparedQuote {
  /** Everything in a quote that does not depend on who works out the price. */
  base: QuoteBase;
  approval: OwnerApprovalCheck;
}

/** Refuses an offer that cannot be sold now, and fills in the parts every quote shares. */
export function prepareQuote(input: IssueQuoteInput): PreparedQuote {
  const { offer, siteUrl, now } = input;
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) throw new XvoisError("CONFIG_ERROR", "The quote time is not a valid timestamp.");
  if (offer.status === "disabled") throw new XvoisError("OFFER_INVALID", `Offer "${offer.id}" is disabled.`);
  if (offer.availability.state === "out_of_stock") throw new XvoisError("OFFER_INVALID", `Offer "${offer.id}" is out of stock.`);
  if (nowMs >= Date.parse(offer.validUntil)) throw new XvoisError("OFFER_STALE", `Offer "${offer.id}" is stale.`);
  const domain = parseSiteDomain(siteUrl);
  const offerDomain = parseSiteDomain(offer.source.url);
  if (offerDomain !== domain) {
    throw new XvoisError("QUOTE_OFFER_MISMATCH", `Offer "${offer.id}" comes from ${offerDomain}, not from ${domain}.`);
  }

  const args = input.request === undefined ? {} : input.request;
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    throw new XvoisError("QUOTE_REQUEST_INVALID", "The quote request must be a JSON object.");
  }
  const check = validateArguments(offer.requestSchema, args);
  if (!check.ok) {
    throw new XvoisError("QUOTE_REQUEST_INVALID", `Quote request does not match the offer request schema: ${check.issues.join(" ")}`);
  }

  const approval = verifyOfferApproval(offer, input.approval, { siteUrl, now });
  const limits = [nowMs + clampQuoteTtlSeconds(input.ttlSeconds) * 1000, Date.parse(offer.validUntil)];
  if (approval.valid && input.approval?.expiresAt) limits.push(Date.parse(input.approval.expiresAt));

  const unidentified: Omit<QuoteBase, "quoteId"> = {
    schemaVersion: QUOTE_SCHEMA_VERSION,
    issuedAt: new Date(nowMs).toISOString(),
    validUntil: new Date(Math.min(...limits)).toISOString(),
    issuer: { name: ISSUER_NAME, keyId: UNSIGNED_KEY_ID },
    merchant: { domain, siteUrl, verified: approval.valid, ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}) },
    offer: { id: offer.id, revision: offer.revision, fingerprint: offerFingerprint(offer), priceType: offer.price.priceType },
    request: { args, hash: hashQuoteRequest(args) },
    terms: {
      ...(offer.terms.cancellation ? { cancellation: offer.terms.cancellation } : {}),
      ...(offer.terms.fulfillment?.estimateText ? { fulfillmentEstimate: offer.terms.fulfillment.estimateText } : {}),
      notes: [...offer.terms.notes],
    },
    conditions: [...(input.conditions ?? [])],
    ...(approval.valid ? { approvalRef: sha256(input.approval) } : {}),
  };
  return { base: { quoteId: `q_${sha256(unidentified).slice(0, 32)}`, ...unidentified }, approval };
}

function sha256(value: unknown): string {
  return createHash("sha256").update(canonicalStringify(value), "utf8").digest("hex");
}

/** `percent` of `amount`, rounded half up. Works on integers, so 4.35% of 1000 is 44 and not 43. */
function percentOf(amount: number, percent: number): number {
  const scale = 1_000_000;
  const divisor = BigInt(scale) * 100n;
  return Number((BigInt(amount) * BigInt(Math.round(percent * scale)) + divisor / 2n) / divisor);
}

function readQuantity(args: Record<string, unknown>): number {
  const quantity = args.quantity;
  if (quantity === undefined) return 1;
  if (typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
    throw new XvoisError("INVALID_ARGUMENTS", `Argument quantity must be a whole number from 1 to ${MAX_QUANTITY}.`);
  }
  return quantity;
}

/**
 * Works out the price of one offer. This is the only place that decides whether a quote is `firm`: a cost
 * that is not fully known makes the quote `indicative` with a reason, and never gets a made-up amount.
 */
export function priceOffer(input: IssueQuoteInput): Omit<Quote, "signature"> {
  const { base, approval } = prepareQuote(input);
  const { offer } = input;
  const unitAmount = offer.price.amount;
  if (!isDirectlyPriced(offer) || !unitAmount) {
    throw new XvoisError("QUOTE_OFFER_NOT_QUOTABLE", "Only a fixed price that needs no further details can be quoted without the seller.");
  }
  if (unitAmount.amount <= 0) throw new XvoisError("QUOTE_OFFER_NOT_QUOTABLE", "An offer without a price above zero cannot be quoted.");

  const args = base.request.args as Record<string, unknown>;
  const quantity = readQuantity(args);
  const money = (amount: number): Money => ({ amount, currency: unitAmount.currency });
  const reasons = [...approval.reasons];
  const extra = Object.keys(args).filter((name) => name !== "quantity");
  if (extra.length > 0) reasons.push(`The price does not take these request details into account: ${extra.join(", ")}.`);

  const subtotal = unitAmount.amount * quantity;
  if (!Number.isSafeInteger(subtotal)) throw new XvoisError("INVALID_ARGUMENTS", "Quote amounts are too large to price safely.");
  const lineItems: QuoteLineItem[] = [
    { id: "item_1", label: offer.title, kind: "item", quantity, billingUnit: offer.price.billingUnit, unitAmount, amount: money(subtotal) },
  ];

  let discount = 0;
  if (input.discount) {
    const { label, bps } = input.discount;
    if (!Number.isInteger(bps) || bps <= 0 || bps >= 10_000) {
      throw new XvoisError("INVALID_ARGUMENTS", "A discount must be more than nothing and less than the whole price.");
    }
    // Rounded down, so the price never goes below what the seller allowed.
    discount = Number((BigInt(subtotal) * BigInt(bps)) / 10_000n);
    if (discount > 0) lineItems.push({ id: "discount_1", label, kind: "discount", quantity: 1, amount: money(-discount) });
  }
  const net = subtotal - discount;

  const { treatment, ratePercent } = offer.price.tax;
  let tax = 0;
  if (treatment === "unknown") reasons.push("The seller does not say whether tax is included in the price.");
  else if (treatment === "excluded" && ratePercent === undefined) {
    reasons.push("Tax is added to this price, but the seller does not state the rate.");
  } else if (treatment === "excluded" && ratePercent !== undefined) {
    tax = percentOf(net, ratePercent);
    if (tax > 0) lineItems.push({ id: "tax_1", label: `Tax (${ratePercent}%)`, kind: "tax", quantity: 1, amount: money(tax) });
  }

  let fees = 0;
  offer.price.fees.forEach((fee, index) => {
    if (fee.paidBy === "seller") return;
    if (fee.paidBy === "unknown") {
      reasons.push(`The seller does not say who pays this cost: ${fee.label}.`);
      return;
    }
    if (fee.amount === undefined && fee.ratePercent === undefined) {
      reasons.push(`The buyer pays an extra cost, but the seller does not state how much: ${fee.label}.`);
      return;
    }
    if (fee.amount !== undefined && !fee.perUnit && quantity > 1) {
      reasons.push(`The seller does not say whether this cost is charged once or for every unit: ${fee.label}.`);
    }
    const units = fee.perUnit ? quantity : 1;
    const fixed = (fee.amount?.amount ?? 0) * units;
    const amount = fixed + (fee.ratePercent === undefined ? 0 : percentOf(net, fee.ratePercent));
    if (amount === 0) return;
    fees += amount;
    lineItems.push({
      id: `fee_${index + 1}`,
      label: fee.label,
      kind: "fee",
      // A part in percent has no price for one unit, so such a line stays one sum.
      ...(fee.amount && fee.ratePercent === undefined
        ? { quantity: units, unitAmount: fee.amount }
        : { quantity: 1, unitAmount: money(amount) }),
      amount: money(amount),
    });
  });

  const total = net + tax + fees;
  if (!Number.isSafeInteger(total)) throw new XvoisError("INVALID_ARGUMENTS", "Quote amounts are too large to price safely.");
  return {
    ...base,
    priceBasis: reasons.length === 0 ? "firm" : "indicative",
    basisReasons: reasons,
    lineItems,
    totals: {
      subtotal: money(subtotal),
      discount: money(discount),
      tax: money(tax),
      fees: money(fees),
      shipping: money(0),
      total: money(total),
    },
  };
}

/** Prices an offer and signs the result. Every issued quote gets its own random id. */
export async function issueQuote(input: IssueQuoteInput, signer: QuoteSigner): Promise<Quote> {
  return signQuote({ ...priceOffer(input), quoteId: `q_${randomUUID()}` }, signer);
}
