import { createHash, createHmac, createPublicKey, timingSafeEqual, verify as cryptoVerify, type KeyObject } from "node:crypto";
import { z } from "zod";
import { billingUnitSchema, moneySchema, priceTypeSchema, type Offer } from "@xvois/compiler";
import { canonicalStringify, hashActionArguments } from "./consent.js";
import { offerFingerprint } from "./offers.js";
import { validateArguments } from "./validation.js";

export const QUOTE_SCHEMA_VERSION = "0.2.0";
export const DEFAULT_QUOTE_TTL_SECONDS = 900;

export const quoteLineItemSchema = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1),
    kind: z.enum(["item", "fee", "discount", "shipping", "tax"]),
    quantity: z.number().min(0),
    /** Required on item lines: 99,000 once is not 99,000 per month. */
    billingUnit: billingUnitSchema.optional(),
    unitAmount: moneySchema.optional(),
    amount: moneySchema,
  })
  .superRefine((line, ctx) => {
    if (line.kind === "item" && line.billingUnit === undefined) {
      ctx.addIssue({ code: "custom", message: "An item line requires billingUnit.", path: ["billingUnit"] });
    }
  });
export type QuoteLineItem = z.infer<typeof quoteLineItemSchema>;

export const quoteTotalsSchema = z.object({
  subtotal: moneySchema,
  discount: moneySchema,
  tax: moneySchema,
  fees: moneySchema,
  shipping: moneySchema,
  total: moneySchema,
});
export type QuoteTotals = z.infer<typeof quoteTotalsSchema>;

export const quoteSignatureSchema = z.object({
  alg: z.enum(["hmac-sha256", "ed25519"]),
  keyId: z.string().min(1),
  value: z.string().min(1),
});

export const quoteSchema = z.object({
  schemaVersion: z.literal(QUOTE_SCHEMA_VERSION),
  quoteId: z.string().min(1),
  issuedAt: z.string().datetime(),
  validUntil: z.string().datetime(),
  /** Who signed the quote. `keyId` always equals `signature.keyId`. */
  issuer: z.object({ name: z.string().min(1), keyId: z.string().min(1) }),
  merchant: z.object({
    domain: z.string().min(1),
    siteUrl: z.string().url(),
    name: z.string().min(1).optional(),
    workspaceId: z.string().optional(),
    verified: z.boolean(),
  }),
  offer: z.object({
    id: z.string().min(1),
    revision: z.number().int().min(1),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    priceType: priceTypeSchema,
  }),
  request: z.object({
    args: z.unknown(),
    hash: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  priceBasis: z.enum(["firm", "indicative"]),
  /** The seller-approved website for this exact quote, when available. */
  checkoutUrl: z.url({ protocol: /^https$/ }).optional(),
  /** Why the quote is only indicative, in plain sentences. Empty for a firm quote. */
  basisReasons: z.array(z.string().min(1)),
  /** sha256 of the owner approval behind the offer. */
  approvalRef: z.string().min(1).optional(),
  lineItems: z.array(quoteLineItemSchema).min(1),
  totals: quoteTotalsSchema,
  terms: z.object({
    cancellation: z.string().optional(),
    fulfillmentEstimate: z.string().optional(),
    notes: z.array(z.string()).default(() => []),
  }),
  conditions: z.array(z.string()).default(() => []),
  signature: quoteSignatureSchema,
});
export type Quote = z.infer<typeof quoteSchema>;

export function parseQuote(input: unknown): Quote {
  return quoteSchema.parse(input);
}

/** Canonical UTF-8 payload signed by a quote signature. `signature` is excluded. */
export function quoteSigningPayload(quote: Quote | Omit<Quote, "signature">): string {
  const record = quote as Record<string, unknown>;
  const { signature: _signature, ...unsigned } = record;
  return canonicalStringify(unsigned);
}

/** Identifies one signed quote: sha256 of its canonical JSON, signature included. */
export function hashQuote(quote: Quote): string {
  return createHash("sha256").update(canonicalStringify(quote), "utf8").digest("hex");
}

export function hashQuoteRequest(args: unknown): string {
  return hashActionArguments(args ?? null);
}

export function clampQuoteTtlSeconds(value?: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_QUOTE_TTL_SECONDS;
  return Math.max(1, Math.min(3600, Math.floor(value)));
}

function parseTime(value: string | Date | undefined): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "string") return Date.parse(value);
  return Number.NaN;
}

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/** A published key used as an HMAC secret would let anyone sign, so it is never accepted as one. */
function isPublicKeyMaterial(key: string | Buffer): boolean {
  if (key.toString().trimStart().startsWith("-----BEGIN")) return true;
  return Buffer.isBuffer(key) && key.subarray(0, ED25519_SPKI_PREFIX.length).equals(ED25519_SPKI_PREFIX);
}

/** Accepts a PEM key, a key object, or the raw base64url form used in the seller key file. */
function readEd25519PublicKey(key: string | Buffer | KeyObject): KeyObject {
  if (typeof key === "string" && /^[A-Za-z0-9_-]{43}$/.test(key.trim())) {
    return createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: key.trim() }, format: "jwk" });
  }
  return typeof key === "string" || Buffer.isBuffer(key) ? createPublicKey(key) : key;
}

/** Verifies only the signature value of a parsed quote. Returns plain-sentence reasons. */
export function verifyQuoteSignature(quote: Quote, key: string | Buffer | KeyObject | undefined): string[] {
  if (key === undefined || key === null || (typeof key === "string" && key.trim() === "")) {
    return ["Quote signature could not be verified because no verification key was provided."];
  }
  if (quote.issuer.keyId !== quote.signature.keyId) return ["Quote signature is invalid because it names a different key than the issuer."];
  let payload: string;
  try {
    payload = quoteSigningPayload(quote);
  } catch {
    return ["Quote signature is invalid because the quote cannot be canonicalized."];
  }
  try {
    if (quote.signature.alg === "hmac-sha256") {
      if ((typeof key !== "string" && !Buffer.isBuffer(key)) || isPublicKeyMaterial(key)) return ["Quote signature is invalid."];
      const expected = createHmac("sha256", key).update(payload, "utf8").digest("base64url");
      const expectedBytes = Buffer.from(expected, "utf8");
      const actualBytes = Buffer.from(quote.signature.value, "utf8");
      if (expectedBytes.length !== actualBytes.length || !timingSafeEqual(expectedBytes, actualBytes)) {
        return ["Quote signature is invalid."];
      }
      return [];
    }
    if (quote.signature.alg === "ed25519") {
      const publicKey = readEd25519PublicKey(key);
      if (publicKey.asymmetricKeyType !== "ed25519") return ["Quote signature is invalid."];
      const ok = cryptoVerify(null, Buffer.from(payload, "utf8"), publicKey, Buffer.from(quote.signature.value, "base64url"));
      return ok ? [] : ["Quote signature is invalid."];
    }
    return ["Quote signature algorithm is not supported."];
  } catch {
    return ["Quote signature is invalid."];
  }
}

export interface QuoteValidationContext {
  now?: string | Date;
  /** Installed offer used to bind this quote. */
  offer?: Offer;
  /** Installed offers, used when `offer` is not provided. */
  offers?: Offer[];
  /** Runtime bundle-shaped offers list, used when `offer` and `offers` are absent. */
  bundle?: { offers?: Offer[] };
  /** Workspace quote TTL setting. Defaults to 900 seconds and is clamped to 1..3600. */
  quoteTtlSeconds?: number;
  /** Local HMAC workspace secret. */
  secret?: string;
  /** Public key for ed25519, or the HMAC secret. */
  publicKeyOrSecret?: string | Buffer | KeyObject;
}

export interface QuoteValidationResult {
  valid: boolean;
  reasons: string[];
  totals?: Quote["totals"];
}

function moneyCurrencies(quote: Quote): Set<string> {
  const currencies = new Set<string>();
  for (const line of quote.lineItems) {
    currencies.add(line.amount.currency);
    if (line.unitAmount) currencies.add(line.unitAmount.currency);
  }
  for (const money of Object.values(quote.totals)) currencies.add(money.currency);
  return currencies;
}

function resolveOffer(quote: Quote, context: QuoteValidationContext): Offer | undefined {
  const installed = Array.isArray(context.offers) ? context.offers : context.bundle?.offers;
  if (Array.isArray(installed)) {
    const match = installed.find((item) => item.id === quote.offer.id);
    if (match) return match;
    return context.offer && context.offer.id === quote.offer.id ? context.offer : undefined;
  }
  return context.offer;
}

/**
 * Deterministic validation of a quote. No model call. Checks schema, currencies, line arithmetic,
 * totals, time bounds, offer binding, request binding, price basis, floor/ceiling, and signature.
 */
export function validateQuote(input: unknown, context: QuoteValidationContext = {}): QuoteValidationResult {
  const schema = quoteSchema.safeParse(input);
  if (!schema.success) {
    const detail = schema.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ");
    return { valid: false, reasons: [`Quote schema is invalid: ${detail}`] };
  }
  const quote = schema.data;
  const reasons: string[] = [];

  const currencies = moneyCurrencies(quote);
  if (currencies.size > 1) {
    reasons.push(`All quote money values must use the same currency (found ${[...currencies].join(", ")}).`);
  }

  let subtotal = 0;
  let discountSum = 0;
  let tax = 0;
  let fees = 0;
  let shipping = 0;
  for (const line of quote.lineItems) {
    if (line.kind === "item" || line.kind === "fee" || line.kind === "shipping") {
      if (!line.unitAmount) {
        reasons.push(`Line "${line.id}" requires a unit amount for its arithmetic.`);
      } else {
        const expected = Math.round(line.quantity * line.unitAmount.amount);
        if (line.amount.amount !== expected) {
          reasons.push(`Line "${line.id}" amount does not equal quantity times unit amount.`);
        }
      }
    } else if (line.kind === "discount") {
      if (line.amount.amount > 0) reasons.push(`Discount line "${line.id}" must not have a positive amount.`);
    } else if (line.kind === "tax" && line.amount.amount < 0) {
      reasons.push(`Tax line "${line.id}" must not be negative.`);
    }
    if (line.kind === "item") subtotal += line.amount.amount;
    else if (line.kind === "discount") discountSum += line.amount.amount;
    else if (line.kind === "tax") tax += line.amount.amount;
    else if (line.kind === "fee") fees += line.amount.amount;
    else if (line.kind === "shipping") shipping += line.amount.amount;
  }
  const discount = -discountSum;
  const expectedTotal = subtotal - discount + tax + fees + shipping;

  if (quote.totals.subtotal.amount !== subtotal) {
    reasons.push("Totals subtotal does not match the sum of item lines.");
  }
  if (quote.totals.discount.amount !== discount) {
    reasons.push("Totals discount does not match the sum of discount lines.");
  }
  if (quote.totals.tax.amount !== tax) reasons.push("Totals tax does not match the sum of tax lines.");
  if (quote.totals.fees.amount !== fees) reasons.push("Totals fees does not match the sum of fee lines.");
  if (quote.totals.shipping.amount !== shipping) {
    reasons.push("Totals shipping does not match the sum of shipping lines.");
  }
  if (quote.totals.total.amount !== expectedTotal) {
    reasons.push("Totals total does not equal subtotal minus discount plus tax, fees, and shipping.");
  }
  if (quote.totals.total.amount <= 0) reasons.push("Quote total must be greater than zero.");

  const issuedMs = Date.parse(quote.issuedAt);
  const validMs = Date.parse(quote.validUntil);
  if (!Number.isFinite(issuedMs) || !Number.isFinite(validMs)) {
    reasons.push("Quote time bounds are invalid.");
  } else {
    if (validMs <= issuedMs) reasons.push("Quote validUntil must be after issuedAt.");
    const ttl = clampQuoteTtlSeconds(context.quoteTtlSeconds);
    if (validMs - issuedMs > ttl * 1000) reasons.push("Quote validity exceeds the allowed TTL.");
    if (context.now !== undefined) {
      const nowMs = parseTime(context.now);
      if (!Number.isFinite(nowMs)) reasons.push("Validation time is invalid.");
      else if (nowMs >= validMs) reasons.push("Quote has expired.");
    }
  }

  const offer = resolveOffer(quote, context);
  if (!offer) {
    reasons.push("The quoted offer is not installed in this bundle.");
  } else {
    if (offer.id !== quote.offer.id) {
      reasons.push("Quote offer id does not match the installed offer id.");
    }
    if (offer.status === "disabled") reasons.push("The quoted offer is disabled.");
    if (offer.availability.state === "out_of_stock") reasons.push("The quoted offer is out of stock.");
    const nowMs = context.now !== undefined ? parseTime(context.now) : Date.now();
    const offerValidMs = Date.parse(offer.validUntil);
    if (Number.isFinite(nowMs) && Number.isFinite(offerValidMs) && nowMs > offerValidMs) {
      reasons.push("The quoted offer is stale.");
    }
    if (offer.revision !== quote.offer.revision) {
      reasons.push("Quote offer revision does not match the installed offer revision.");
    }
    if (offerFingerprint(offer) !== quote.offer.fingerprint) {
      reasons.push("Quote offer fingerprint does not match the installed offer fingerprint.");
    }
    if (offer.price.priceType !== quote.offer.priceType) {
      reasons.push("Quote price type does not match the installed offer price type.");
    }
  }

  if (offer) {
    const argsCheck = validateArguments(offer.requestSchema, quote.request.args);
    if (!argsCheck.ok) {
      reasons.push(`Quote request does not match the offer request schema: ${argsCheck.issues.join(" ")}`);
    }
  }
  if (hashQuoteRequest(quote.request.args) !== quote.request.hash) {
    reasons.push("Quote request hash does not match the request arguments.");
  }

  if (quote.priceBasis === "firm" && quote.basisReasons.length > 0) reasons.push("A firm quote must not have open basisReasons.");
  if (quote.priceBasis === "indicative" && quote.basisReasons.length === 0) {
    reasons.push("An indicative quote must say in basisReasons why it is not firm.");
  }

  if (offer) {
    const total = quote.totals.total;
    const min = offer.price.minAmount;
    const max = offer.price.maxAmount;
    if (min) {
      if (min.currency !== total.currency) {
        reasons.push("Offer minimum amount currency does not match the quote total currency.");
      } else if (total.amount < min.amount) {
        reasons.push("Quote total is below the offer minimum amount floor.");
      }
    }
    if (max) {
      if (max.currency !== total.currency) {
        reasons.push("Offer maximum amount currency does not match the quote total currency.");
      } else if (total.amount > max.amount) {
        reasons.push("Quote total is above the offer maximum amount ceiling.");
      }
    }
  }

  const key = context.publicKeyOrSecret ?? context.secret;
  reasons.push(...verifyQuoteSignature(quote, key));

  return { valid: reasons.length === 0, reasons, totals: quote.totals };
}
