import { z } from "zod";
import { moneySchema, type Money } from "@xvois/compiler";
import { XvoisError } from "@xvois/shared";
import type { Store, StoreDocument } from "@xvois/store";
import { canonicalStringify, verifyCompact, type CompactSigner, type Quote } from "@xvois/trust";
import { systemClock, toDocument } from "./documents.js";
import type { Mandate } from "./types.js";

export type MandateTerms = Omit<Mandate, "signature">;

/** In `allowedSellers` or `allowedOffers`, allows every seller or offer. An empty list allows none. */
export const MANDATE_ANY = "*";

/** Also a safe document id in every store. */
const MANDATE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const id = z.string().regex(MANDATE_ID);
const cap = moneySchema.refine((money) => Number.isSafeInteger(money.amount) && money.amount > 0, "must be greater than zero");
const allowed = z.array(z.string().min(1).max(253)).min(1).max(100);

const mandateSchema: z.ZodType<Mandate> = z
  .strictObject({
    version: z.literal("xvois-mandate-v1"),
    id,
    buyerId: z.string().min(1).max(200),
    maxPerOrder: cap,
    maxPerMonth: cap,
    allowedSellers: allowed,
    allowedOffers: allowed,
    issuedAt: z.string().datetime(),
    expiresAt: z.string().datetime(),
    signature: z.strictObject({ alg: z.literal("ed25519"), keyId: z.string().min(1), value: z.string().min(1) }),
  })
  .refine((mandate) => mandate.maxPerOrder.currency === mandate.maxPerMonth.currency, "Both caps must use one currency.")
  .refine((mandate) => Date.parse(mandate.expiresAt) > Date.parse(mandate.issuedAt), "expiresAt must be after issuedAt.");

/** Signs with the key of a person. An agent must never hold this signer. */
export async function signMandate(terms: MandateTerms, signer: CompactSigner): Promise<Mandate> {
  const value = (await signer.sign(terms)).split(".")[1] ?? "";
  return { ...terms, signature: { alg: signer.alg, keyId: signer.keyId, value } };
}

export function verifyMandateSignature(mandate: Mandate, publicKey: string): boolean {
  const { signature, ...terms } = mandate;
  const body = Buffer.from(canonicalStringify(terms), "utf8").toString("base64url");
  return verifyCompact(`${body}.${signature.value}`, publicKey).valid;
}

export function isMandateId(value: unknown): value is string {
  return typeof value === "string" && MANDATE_ID.test(value);
}

/** Calendar month in UTC, as YYYY-MM. */
export function utcMonth(at: string): string {
  return new Date(at).toISOString().slice(0, 7);
}

/** Why the mandate does not cover this quote. Empty when it does. Never names an amount, because the seller can read it. */
export function mandateLimitReasons(mandate: Mandate, context: { quote: Quote; used: Money; now: string }): string[] {
  const { quote, used, now } = context;
  const { total } = quote.totals;
  const reasons: string[] = [];
  const nowMs = Date.parse(now);
  if (quote.priceBasis !== "firm") reasons.push("The quote is not firm.");
  if (nowMs < Date.parse(mandate.issuedAt)) reasons.push("The mandate is not valid yet.");
  if (nowMs >= Date.parse(mandate.expiresAt)) reasons.push("The mandate has expired.");
  if (total.currency !== mandate.maxPerOrder.currency || total.currency !== used.currency) {
    reasons.push("The mandate is for another currency.");
  } else {
    if (total.amount > mandate.maxPerOrder.amount) reasons.push("The order is above the limit per order.");
    if (used.amount + total.amount > mandate.maxPerMonth.amount) reasons.push("The order is above the limit for this month.");
  }
  const sellers = mandate.allowedSellers.map((seller) => seller.toLowerCase());
  if (!sellers.includes(MANDATE_ANY) && !sellers.includes(quote.merchant.domain.toLowerCase()))
    reasons.push("The seller is not on the list.");
  if (!mandate.allowedOffers.includes(MANDATE_ANY) && !mandate.allowedOffers.includes(quote.offer.id)) {
    reasons.push("The offer is not on the list.");
  }
  return reasons;
}

/** What `mandates` holds. The signed mandate itself never changes. */
export interface MandateRecord extends StoreDocument {
  mandate: Mandate;
  buyerId: string;
  registeredBy: string;
  revokedAt?: string;
}

/** What `mandate_usage` holds, under `mandateUsageId(mandateId, period)`. */
export interface MandateUsageRecord extends StoreDocument {
  mandateId: string;
  period: string;
  amount: number;
  currency: string;
}

export function mandateUsageId(mandateId: string, period: string): string {
  return `${mandateId}:${period}`;
}

/**
 * Finds the public key (raw 32 bytes, base64url) of a person who may sign for this buyer. It must only
 * return keys that a signed-in person enrolled. A key that the agent enrolled would let it approve itself.
 */
export type MandateKeyResolver = (input: { keyId: string; buyerId: string }) => Promise<string | undefined>;

export class MandateService {
  private readonly store: Store;
  private readonly now: () => string;
  private readonly publicKeyFor: MandateKeyResolver;

  constructor(options: { store: Store; now?: () => string; publicKeyFor: MandateKeyResolver }) {
    this.store = options.store;
    this.now = options.now ?? systemClock;
    this.publicKeyFor = options.publicKeyFor;
  }

  /** `humanId` always comes from a signed-in person, never from request input. */
  async register(input: { mandate: unknown; humanId: string }): Promise<Mandate> {
    const parsed = mandateSchema.safeParse(input.mandate);
    if (!parsed.success) {
      const detail = parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`.trim()).join("; ");
      throw new XvoisError("MANDATE_INVALID", `The mandate is not valid: ${detail}`);
    }
    const mandate = parsed.data;
    if (!input.humanId || input.humanId === mandate.buyerId) {
      throw new XvoisError("FORBIDDEN", "A person must register the mandate.");
    }
    const publicKey = await this.publicKeyFor({ keyId: mandate.signature.keyId, buyerId: mandate.buyerId });
    if (!publicKey || !verifyMandateSignature(mandate, publicKey)) {
      throw new XvoisError("MANDATE_INVALID", "The mandate is not signed by a known person.");
    }
    return this.store.transaction(async (tx) => {
      const existing = await tx.get<MandateRecord>("mandates", mandate.id);
      if (existing) {
        if (canonicalStringify(existing.mandate) === canonicalStringify(mandate)) return existing.mandate;
        throw new XvoisError("CONFLICT", "Another mandate already uses this id.");
      }
      tx.set("mandates", mandate.id, toDocument({ mandate, buyerId: mandate.buyerId, registeredBy: input.humanId }));
      return mandate;
    });
  }

  /** Takes effect for the next order. Orders that already have consent keep it. */
  async revoke(input: { mandateId: string; humanId: string }): Promise<void> {
    if (!isMandateId(input.mandateId)) throw new XvoisError("NOT_FOUND", "Mandate not found.");
    await this.store.transaction(async (tx) => {
      const record = await tx.get<MandateRecord>("mandates", input.mandateId);
      if (!record || record.registeredBy !== input.humanId) throw new XvoisError("NOT_FOUND", "Mandate not found.");
      if (!record.revokedAt) tx.set("mandates", input.mandateId, toDocument({ ...record, revokedAt: this.now() }));
    });
  }
}
