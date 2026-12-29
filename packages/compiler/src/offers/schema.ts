import { z } from "zod";
import { evidenceSchema, jsonSchemaSchema } from "../capability-ir/schema.js";

export const OFFERS_SCHEMA_VERSION = "0.2.0";
const LEGACY_OFFERS_SCHEMA_VERSION = "0.1.0";

/** Money is an integer in minor units (IDR: 0, JPY: 0, USD: 2) plus an ISO 4217 code. The sign is
 *  checked by the owner of the object: offers require non-negative amounts, quote discounts are negative. */
export const moneySchema = z.object({
  amount: z.number().int(),
  currency: z.string().regex(/^[A-Z]{3}$/),
});
export type Money = z.infer<typeof moneySchema>;

export const offerKindSchema = z.enum(["product", "service", "booking"]);
export type OfferKind = z.infer<typeof offerKindSchema>;

export const billingUnitSchema = z.enum(["once", "per_night", "per_hour", "per_person", "per_month"]);
export type BillingUnit = z.infer<typeof billingUnitSchema>;

export const priceTypeSchema = z.enum(["fixed", "from", "range", "quote_only"]);
export type PriceType = z.infer<typeof priceTypeSchema>;

export const availabilityStateSchema = z.enum(["in_stock", "out_of_stock", "on_request", "unknown"]);
export type AvailabilityState = z.infer<typeof availabilityStateSchema>;

export const offerStatuses = ["discovered", "owner_confirmed", "verified", "disabled"] as const;
export type OfferStatus = (typeof offerStatuses)[number];
export const offerStatusSchema = z.enum(offerStatuses);

/** `unknown` means the page does not say. It is never read as "tax free". */
export const taxTreatmentSchema = z.enum(["included", "excluded", "unknown"]);
export type TaxTreatment = z.infer<typeof taxTreatmentSchema>;

export const offerTaxSchema = z.object({
  treatment: taxTreatmentSchema,
  ratePercent: z.number().min(0).max(100).optional(),
});
export type OfferTax = z.infer<typeof offerTaxSchema>;

/** A mandatory cost next to the price. Without `amount` and `ratePercent` the cost exists but is not known. */
export const offerFeeSchema = z.object({
  kind: z.string().min(1),
  label: z.string().min(1),
  paidBy: z.enum(["seller", "buyer", "unknown"]),
  amount: moneySchema.optional(),
  ratePercent: z.number().min(0).max(100).optional(),
  /** `amount` is for each unit. Without it, the offer does not say whether it is charged once or for every unit. */
  perUnit: z.literal(true).optional(),
});
export type OfferFee = z.infer<typeof offerFeeSchema>;

export const offerPriceSchema = z
  .object({
    priceType: priceTypeSchema,
    billingUnit: billingUnitSchema,
    amount: moneySchema.optional(),
    minAmount: moneySchema.optional(),
    maxAmount: moneySchema.optional(),
    tax: offerTaxSchema,
    fees: z.array(offerFeeSchema).default(() => []),
  })
  .superRefine((price, ctx) => {
    const add = (message: string, path: Array<string | number> = []) => ctx.addIssue({ code: "custom", message, path });

    const present: Array<[string, Money]> = [];
    if (price.amount !== undefined) present.push(["amount", price.amount]);
    if (price.minAmount !== undefined) present.push(["minAmount", price.minAmount]);
    if (price.maxAmount !== undefined) present.push(["maxAmount", price.maxAmount]);

    for (const [field, money] of present) {
      if (money.amount < 0) add(`${field} must not be negative.`, [field, "amount"]);
    }
    const currencies = new Set(present.map(([, money]) => money.currency));
    if (currencies.size > 1) add("amount, minAmount, and maxAmount must use one currency.");
    price.fees.forEach((fee, index) => {
      if (!fee.amount) return;
      if (fee.amount.amount < 0) add("A fee amount must not be negative.", ["fees", index, "amount"]);
      if (currencies.size > 0 && !currencies.has(fee.amount.currency)) {
        add("A fee amount must use the price currency.", ["fees", index, "amount"]);
      }
    });

    switch (price.priceType) {
      case "fixed":
        if (price.amount === undefined) add("A fixed offer requires amount.", ["amount"]);
        if (price.minAmount !== undefined) add("A fixed offer must not set minAmount.", ["minAmount"]);
        if (price.maxAmount !== undefined) add("A fixed offer must not set maxAmount.", ["maxAmount"]);
        break;
      case "from":
        if (price.minAmount === undefined) add("A from offer requires minAmount.", ["minAmount"]);
        if (price.amount !== undefined) add("A from offer must not set amount.", ["amount"]);
        if (price.maxAmount !== undefined) add("A from offer must not set maxAmount.", ["maxAmount"]);
        break;
      case "range":
        if (price.minAmount === undefined) add("A range offer requires minAmount.", ["minAmount"]);
        if (price.maxAmount === undefined) add("A range offer requires maxAmount.", ["maxAmount"]);
        if (price.amount !== undefined) add("A range offer must not set amount.", ["amount"]);
        if (price.minAmount && price.maxAmount && price.minAmount.currency === price.maxAmount.currency) {
          if (price.minAmount.amount > price.maxAmount.amount) add("minAmount must not be greater than maxAmount.", ["minAmount"]);
        }
        break;
      case "quote_only":
        if (price.amount !== undefined) add("A quote_only offer must not set amount.", ["amount"]);
        if (price.minAmount !== undefined) add("A quote_only offer must not set minAmount.", ["minAmount"]);
        if (price.maxAmount !== undefined) add("A quote_only offer must not set maxAmount.", ["maxAmount"]);
        break;
    }
  });
export type OfferPrice = z.infer<typeof offerPriceSchema>;

export const offerAvailabilitySchema = z.object({
  state: availabilityStateSchema,
  checkedAt: z.string().datetime(),
});
export type OfferAvailability = z.infer<typeof offerAvailabilitySchema>;

export const offerTermsSchema = z.object({
  cancellation: z.string().min(1).optional(),
  fulfillment: z
    .object({
      mode: z.enum(["shipping", "pickup", "digital", "onsite"]).optional(),
      estimateText: z.string().optional(),
    })
    .optional(),
  notes: z.array(z.string()).default(() => []),
});
export type OfferTerms = z.infer<typeof offerTermsSchema>;

export const offerSourceSchema = z.object({
  adapter: z.string().min(1),
  url: z.string().url(),
  sourceKey: z.string().min(1),
});
export type OfferSource = z.infer<typeof offerSourceSchema>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Upgrades an offer written at 0.1.0. Its `included: false` meant both "not included" and "not known",
 * so it only becomes `excluded` when a rate proves that tax was considered.
 */
function upgradeOffer(input: unknown): unknown {
  if (!isRecord(input) || input.schemaVersion !== LEGACY_OFFERS_SCHEMA_VERSION) return input;
  const price = input.price;
  if (!isRecord(price) || !isRecord(price.tax) || typeof price.tax.included !== "boolean") return input;
  const { included, ratePercent } = price.tax;
  const treatment: TaxTreatment = included ? "included" : ratePercent !== undefined ? "excluded" : "unknown";
  return {
    ...input,
    schemaVersion: OFFERS_SCHEMA_VERSION,
    price: { ...price, tax: { treatment, ...(ratePercent !== undefined ? { ratePercent } : {}) } },
  };
}

const currentOfferSchema = z
  .object({
    schemaVersion: z.literal(OFFERS_SCHEMA_VERSION),
    id: z
      .string()
      .regex(/^[a-z][a-z0-9_]*$/)
      .max(64),
    revision: z.number().int().min(1),
    kind: offerKindSchema,
    title: z.string().min(1),
    description: z.string().min(1),
    price: offerPriceSchema,
    availability: offerAvailabilitySchema,
    terms: offerTermsSchema,
    requestSchema: jsonSchemaSchema.default(() => ({})),
    capabilityId: z.string().optional(),
    source: offerSourceSchema,
    evidence: z.array(evidenceSchema).min(1),
    confidence: z.number().min(0).max(1),
    observedAt: z.string().datetime(),
    validUntil: z.string().datetime(),
    status: offerStatusSchema,
  })
  .superRefine((offer, ctx) => {
    const observedMs = Date.parse(offer.observedAt);
    const validMs = Date.parse(offer.validUntil);
    if (Number.isFinite(observedMs) && Number.isFinite(validMs) && validMs <= observedMs) {
      ctx.addIssue({ code: "custom", message: "validUntil must be after observedAt.", path: ["validUntil"] });
    }
  });

/** Reads offers at 0.2.0 and 0.1.0. The parsed value is always 0.2.0. */
export const offerSchema = z.preprocess(upgradeOffer, currentOfferSchema);
export type Offer = z.infer<typeof offerSchema>;

export function parseOffer(input: unknown): Offer {
  return offerSchema.parse(input);
}
