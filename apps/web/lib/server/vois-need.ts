import { z } from "zod";
import { minorUnitDigits } from "../agent/offers";
import { SEARCH_CURRENCIES, SEARCH_UNITS } from "../seller-search";
import type { VoisNeed } from "../vois-shop";

/** What a model understood of a request, before anything is looked up. */
export const MODEL_NEED = z.object({
  product: z.string().trim().min(1).max(100),
  product_in_buyer_language: z.string().trim().min(1).max(100).nullish(),
  how_many: z.number().int().positive().max(1_000).nullish(),
  quantity: z.number().int().positive().max(1_000).nullish(),
  weight_grams: z.number().int().positive().max(1_000_000).nullish(),
  budget: z.number().positive().max(1e12).nullish(),
  budget_currency: z.enum(SEARCH_CURRENCIES).nullish(),
  budget_period: z.enum(SEARCH_UNITS).nullish(),
  city: z.string().trim().min(1).max(100).nullish(),
  deadline: z.string().trim().min(1).max(40).nullish(),
});
export type ModelNeed = z.infer<typeof MODEL_NEED>;

export function needFrom(args: ModelNeed): VoisNeed {
  const currency = args.budget_currency;
  const amount = args.budget && currency ? Math.round(args.budget * 10 ** minorUnitDigits(currency)) : 0;
  return {
    product: args.product,
    ...(args.product_in_buyer_language ? { alsoCalled: [args.product_in_buyer_language] } : {}),
    ...(args.how_many ? { count: args.how_many } : {}),
    pieces: args.quantity ?? null,
    grams: args.weight_grams ?? null,
    budget: currency && Number.isSafeInteger(amount) && amount > 0 ? { amount, currency, billingUnit: args.budget_period ?? "once" } : null,
    anyPeriod: !args.budget_period,
    city: args.city ?? null,
    deadline: args.deadline ?? null,
  };
}
