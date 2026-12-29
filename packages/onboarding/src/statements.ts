import { createHash } from "node:crypto";
import { OFFERS_SCHEMA_VERSION, toId, type Offer } from "@xvois/compiler";
import { canonicalStringify } from "@xvois/trust";
import { z } from "zod";
import type { BuyLinks } from "./buy-links.js";
import type { ApprovalInput, OwnerStatement } from "./contract.js";

const CURRENCIES = new Set(Intl.supportedValuesOf("currency"));
export const MAX_STATEMENTS = 40;
const offerId = z.string().min(1).max(64);

/** Text that people type. Invisible characters go, because they can hide something or turn the reading direction. */
export const typed = (max: number) =>
  z
    .string()
    .max(max * 2)
    .transform((text) =>
      text
        .replace(/[\p{Cf}]/gu, "")
        .replace(/[\p{Cc}\s]+/gu, " ")
        .trim(),
    )
    .pipe(z.string().min(1).max(max));

export const ownerStatementSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("fact"), text: typed(500) }),
  z.strictObject({ kind: z.literal("tax"), offerId, included: z.boolean(), ratePercent: z.number().min(0).max(100).optional() }),
  z
    .strictObject({
      kind: z.literal("fee"),
      offerId,
      feeKind: z.string().min(1).max(100),
      paidBy: z.enum(["seller", "buyer"]),
      amount: z.number().int().nonnegative().max(1_000_000_000_000).optional(),
    })
    .refine(({ paidBy, amount }) => paidBy === "buyer" || amount === undefined, "An amount is needed only for a fee the buyer pays."),
  z.strictObject({
    kind: z.literal("price"),
    title: typed(120),
    /** In the smallest unit of the currency, like every amount in XVOIS. */
    amount: z.number().int().positive().max(1_000_000_000_000),
    currency: z.string().refine((code) => CURRENCIES.has(code), "Use a currency code, for example USD."),
    period: z.enum(["once", "month", "year"]),
  }),
  /** Only the size is checked here. `readBuyLink` says what is wrong with an address in words for the owner. */
  z.strictObject({ kind: z.literal("link"), to: z.string().min(1).max(2_000), offerId: z.string().min(1).max(64).optional() }),
]) satisfies z.ZodType<OwnerStatement, unknown>;

const fingerprint = z.string().regex(/^[0-9a-f]{64}$/);
const comparison = z.strictObject({
  emailsPerPack: z.number().int().min(1).max(100_000_000),
  maxPacks: z.number().int().min(1).max(1_000),
});
export const approvalInputSchema = z.strictObject({
  part: z.enum(["prices", "pages"]).optional(),
  pages: z.array(z.strictObject({ url: z.string().min(1).max(4_000), fingerprint })).max(100),
  hostedQuoteKey: z.boolean().optional(),
  offers: z.array(z.strictObject({ id: z.string().min(1).max(64), fingerprint, comparison: comparison.nullish() })).max(500),
  statements: z.array(ownerStatementSchema).max(MAX_STATEMENTS),
}) satisfies z.ZodType<ApprovalInput, unknown>;

export interface AppliedStatements {
  /** The prices of the website with the cost statements in them, then the prices that the owner gave. */
  offers: Offer[];
  /** What the owner added to a price, by the id of the price. */
  notes: Record<string, string>;
  /** Not a part of the prices, so an address never changes what a signed quote says. */
  links: BuyLinks;
  /** Statements that do not count, because the website says something else. */
  conflicts: Array<{ statement: OwnerStatement; reason: string }>;
}

const sameTitle = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

type PriceStatement = Extract<OwnerStatement, { kind: "price" }>;

/** XVOIS has no yearly unit, so a year is one purchase with the year in its name. */
const titleOf = ({ title, period }: PriceStatement) => (period === "year" ? `${title} (for one year)` : title);

function ownerOffer(statement: PriceStatement, site: { siteUrl: string; at: string; validUntil: string }): Offer {
  const { amount, currency, period } = statement;
  const title = titleOf(statement);
  const key = createHash("sha256")
    .update(canonicalStringify([title.toLowerCase(), period]), "utf8")
    .digest("hex")
    .slice(0, 10);
  const note = "The owner gave this price. It is not on the website.";
  return {
    schemaVersion: OFFERS_SCHEMA_VERSION,
    id: `owner_${toId(title).slice(0, 40)}_${key}`,
    revision: 1,
    kind: "service",
    title,
    description: note,
    price: {
      priceType: "fixed",
      billingUnit: period === "month" ? "per_month" : "once",
      amount: { amount, currency },
      tax: { treatment: "unknown" },
      fees: [],
    },
    availability: { state: "unknown", checkedAt: site.at },
    terms: { notes: [note] },
    requestSchema: {},
    source: { adapter: "owner", url: site.siteUrl, sourceKey: `owner:${key}` },
    evidence: [{ type: "owner", note, observedAt: site.at }],
    confidence: 1,
    observedAt: site.at,
    validUntil: site.validUntil,
    status: "discovered",
  };
}

export const isOwnerOffer = (offer: Offer): boolean => offer.source.adapter === "owner";

/**
 * Puts what the owner says into the prices themselves, so it is part of the approved fingerprint and of the signed quote.
 * The website wins: a statement against it does not count until the owner decides again.
 */
export function applyStatements(
  offers: readonly Offer[],
  statements: readonly OwnerStatement[],
  site: { siteUrl: string; at: string; validUntil: string },
): AppliedStatements {
  const conflicts: AppliedStatements["conflicts"] = [];
  const notes: Record<string, string> = {};
  const byId = new Map(offers.map((offer) => [offer.id, offer]));

  for (const statement of statements) {
    if (statement.kind !== "price") continue;
    const offer = ownerOffer(statement, site);
    const other = offers.find(({ title, price }) => sameTitle(title, statement.title) && price.billingUnit === offer.price.billingUnit);
    const written = other?.price.amount;
    if (statement.period !== "year" && written && (written.amount !== statement.amount || written.currency !== statement.currency)) {
      conflicts.push({ statement, reason: `The website gives another price for ${statement.title}.` });
    } else if (byId.has(offer.id)) {
      conflicts.push({ statement, reason: `There are two prices for ${statement.title}. Keep one.` });
    } else {
      byId.set(offer.id, offer);
      notes[offer.id] = "price given by the owner";
    }
  }

  const taxed = new Set<string>();
  for (const statement of statements) {
    if (statement.kind !== "tax") continue;
    const offer = byId.get(statement.offerId);
    if (!offer) {
      conflicts.push({ statement, reason: "The price that this tax belongs to is not on the website any more." });
      continue;
    }
    const treatment = statement.included ? "included" : "excluded";
    const { treatment: written, ratePercent: writtenRate } = offer.price.tax;
    const { ratePercent } = statement;
    if (
      taxed.has(offer.id) ||
      (written !== "unknown" && written !== treatment) ||
      (writtenRate !== undefined && ratePercent !== undefined && writtenRate !== ratePercent)
    ) {
      conflicts.push({ statement, reason: `The tax of ${offer.title} is given in two different ways.` });
      continue;
    }
    taxed.add(offer.id);
    if (written === treatment && (ratePercent === undefined || writtenRate === ratePercent)) continue;
    const rate = ratePercent ?? writtenRate;
    const text = statement.included ? "tax is included" : rate === undefined ? "tax is added" : `tax is added at ${rate}%`;
    byId.set(offer.id, {
      ...offer,
      price: { ...offer.price, tax: { treatment, ...(rate !== undefined ? { ratePercent: rate } : {}) } },
      terms: { ...offer.terms, notes: [...offer.terms.notes, `According to the owner, ${text}.`] },
    });
    notes[offer.id] = [notes[offer.id], text].filter(Boolean).join(", ");
  }

  const confirmedFees = new Set<string>();
  for (const statement of statements) {
    if (statement.kind !== "fee") continue;
    const { offerId, feeKind, paidBy, amount } = statement;
    const offer = byId.get(offerId);
    const currency = offer?.price.amount?.currency;
    const fees = offer?.price.fees.filter(({ kind }) => kind === feeKind) ?? [];
    const [fee] = fees;
    const key = JSON.stringify([offerId, feeKind]);
    if (!offer || !currency || !fee || fees.length !== 1) {
      conflicts.push({ statement, reason: "The website no longer gives this fee for one price." });
      continue;
    }
    if (
      confirmedFees.has(key) ||
      (fee.paidBy !== "unknown" && fee.paidBy !== paidBy) ||
      (amount !== undefined && ((fee.amount !== undefined && fee.amount.amount !== amount) || fee.ratePercent !== undefined))
    ) {
      conflicts.push({ statement, reason: `The fee for ${offer.title} is given in two different ways.` });
      continue;
    }
    if (paidBy === "buyer" && amount === undefined && fee.amount === undefined && fee.ratePercent === undefined) {
      conflicts.push({ statement, reason: `Confirm how much the buyer pays for the fee on ${offer.title}.` });
      continue;
    }
    confirmedFees.add(key);
    if (fee.paidBy === paidBy && (amount === undefined || fee.amount?.amount === amount)) continue;
    const text = `the ${fee.label.toLowerCase()} is paid by the ${paidBy}`;
    byId.set(offerId, {
      ...offer,
      price: {
        ...offer.price,
        fees: offer.price.fees.map((item) =>
          item === fee
            ? { ...fee, paidBy, ...(amount !== undefined ? { amount: { amount, currency }, perUnit: true as const } : {}) }
            : item,
        ),
      },
      terms: { ...offer.terms, notes: [...offer.terms.notes, `According to the owner, ${text}.`] },
    });
    notes[offerId] = [notes[offerId], text].filter(Boolean).join(", ");
  }

  const links: BuyLinks = { offers: {} };
  for (const statement of statements) {
    if (statement.kind !== "link") continue;
    const { to, offerId } = statement;
    if (offerId === undefined) {
      if (links.general) conflicts.push({ statement, reason: "There are two addresses for all prices. Keep one." });
      else links.general = to;
      continue;
    }
    const offer = byId.get(offerId);
    if (!offer) conflicts.push({ statement, reason: "The price that this address belongs to is not on the website any more." });
    else if (Object.hasOwn(links.offers, offerId)) {
      conflicts.push({ statement, reason: `There are two addresses for ${offer.title}. Keep one.` });
    } else links.offers[offerId] = to;
  }
  return { offers: [...byId.values()], notes, links, conflicts };
}
