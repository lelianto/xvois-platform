import { z } from "zod";
import type { BetterTerms, DealRule, DealTerms } from "./contract.js";

const MONTHS = 12;
const MAX_QUANTITY = 80_000;
/** Half the price is already far more than a program should give away alone. */
const MAX_AUTOMATIC_BPS = 5_000;
const SHOWN = 2;

const discount = z.number().int().min(1).max(MAX_AUTOMATIC_BPS);

export const dealTermsSchema = z.strictObject({
  quantity: z.number().int().min(1).max(MAX_QUANTITY),
  payment: z.enum(["monthly", "yearly"]),
}) satisfies z.ZodType<DealTerms, unknown>;

export const dealRuleSchema = z
  .strictObject({
    offerId: z.string().min(1).max(64),
    unit: z
      .string()
      .trim()
      .regex(/^[\p{L}\p{N}][\p{L}\p{N} -]{0,29}$/u, "Use a short word, for example user."),
    volume: z.array(z.strictObject({ from: z.number().int().min(2).max(MAX_QUANTITY), discountBps: discount })).max(5),
    yearlyBps: discount.optional(),
    maxDiscountBps: discount,
    maxQuantity: z.number().int().min(1).max(MAX_QUANTITY),
  })
  .superRefine(({ volume, yearlyBps, maxDiscountBps, maxQuantity }, ctx) => {
    const wrong = (message: string) => ctx.addIssue({ code: "custom", message });
    volume.forEach((step, index) => {
      const before = volume[index - 1];
      if (before && (step.from <= before.from || step.discountBps <= before.discountBps)) {
        wrong("Each step needs a larger quantity and a larger discount than the one before.");
      }
      if (step.discountBps > maxDiscountBps) wrong("A step gives more than your limit.");
      if (step.from > maxQuantity) wrong("A step starts above the largest quantity.");
    });
    if (yearlyBps !== undefined && yearlyBps > maxDiscountBps) wrong("The discount for a year gives more than your limit.");
  }) satisfies z.ZodType<DealRule, unknown>;

/** Follows from the terms alone. Asking again, or as somebody else, changes nothing. */
export function discountFor(rule: DealRule, { quantity, payment }: DealTerms): number {
  const step = rule.volume.reduce((best, { from, discountBps }) => (quantity >= from ? Math.max(best, discountBps) : best), 0);
  return Math.min(step + (payment === "yearly" ? (rule.yearlyBps ?? 0) : 0), rule.maxDiscountBps);
}

/** False means that only the owner can give a price. */
export const isWithinRule = (rule: DealRule, { quantity, payment }: DealTerms): boolean =>
  quantity <= rule.maxQuantity && (payment === "monthly" || rule.yearlyBps !== undefined);

/**
 * Terms with a larger discount, never a lower price for the same terms. With a `target` for one unit, those that reach it
 * come first. The smallest commitment is always in front.
 */
export function betterTerms(rule: DealRule, now: DealTerms, { list, target }: { list: number; target?: number }): BetterTerms[] {
  const current = discountFor(rule, now);
  const quantities = [now.quantity, ...rule.volume.map(({ from }) => from).filter((from) => from > now.quantity)];
  const payments = now.payment === "monthly" && rule.yearlyBps !== undefined ? (["monthly", "yearly"] as const) : [now.payment];
  const unitPrice = (bps: number) => (list * (10_000 - bps)) / 10_000;
  const commitment = ({ quantity, payment, discountBps }: BetterTerms) =>
    quantity * unitPrice(discountBps) * (payment === "yearly" ? MONTHS : 1);
  return quantities
    .flatMap((quantity) => payments.map((payment) => ({ quantity, payment })))
    .filter((terms) => isWithinRule(rule, terms))
    .map((terms) => {
      const discountBps = discountFor(rule, terms);
      return { ...terms, discountBps, reachesTarget: target !== undefined && unitPrice(discountBps) <= target };
    })
    .filter(({ discountBps }) => discountBps > current)
    .sort((a, b) => Number(b.reachesTarget) - Number(a.reachesTarget) || commitment(a) - commitment(b))
    .slice(0, SHOWN);
}
