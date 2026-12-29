import { currencyExponent, parseAmountText } from "@xvois/compiler";
import { z } from "zod";

/** What a model found in the text of a website. It is only a pointer: `checkedPlan` reads the price from the page itself. */
export const PLANS = z.object({
  plans: z
    .array(z.object({ name: z.string().max(120), price: z.number().positive(), currency: z.string().max(5), quote: z.string().max(400) }))
    .max(20),
});
export type FoundPlan = z.infer<typeof PLANS>["plans"][number];

export interface CheckedPlan {
  title: string;
  /** In the smallest unit of the currency. */
  amount: number;
  currency: string;
  period: "once" | "per_month";
  /** The real price can be higher, because it counts for each unit or says "from". */
  startsAt: boolean;
}

const MAX_QUOTE = 160;
const AMOUNT = /(US\$|\$|€|£|USD|EUR|GBP|IDR|Rp)\.?\s?(\d[\d.,]*)|(\d[\d.,]*)\s?(USD|EUR|GBP|IDR)\b/gi;
const CURRENCY: Record<string, string> = { $: "USD", US$: "USD", "€": "EUR", "£": "GBP", RP: "IDR" };
const MONTH = /\/\s?mo\b|month|bulan|\bbln\b/i;
const YEAR = /year|annual|\/\s?yr\b|tahun/i;
const FROM = /\b(?:from|starting|starts|mulai)\b/i;
/** "$2/monitor per month" is the price of one monitor. */
const EACH = /\d\s?(?:\/|per )\s?(?!mo\b|month|bulan|bln)([a-z]{3,20})/i;

const flat = (text: string) => text.replace(/\s+/g, " ").trim();

function amountsIn(text: string): Array<{ amount: number; currency: string }> {
  return [...text.matchAll(AMOUNT)].flatMap(([, sign, after, before, code]) => {
    const name = (sign ?? code ?? "").toUpperCase();
    const currency = CURRENCY[name] ?? name;
    const amount = parseAmountText((after ?? before ?? "").replace(/[.,]+$/, ""), currencyExponent(currency));
    return amount === undefined ? [] : [{ amount, currency }];
  });
}

/** The plan as the page says it, or undefined when the page does not say so. */
export function checkedPlan(page: string, plan: FoundPlan, siteName: string): CheckedPlan | undefined {
  const text = flat(page);
  const quote = flat(plan.quote);
  if (!quote || quote.length > MAX_QUOTE || !text.toLowerCase().includes(quote.toLowerCase())) return undefined;
  const currency = plan.currency.toUpperCase();
  const amounts = amountsIn(quote).filter((found) => found.currency === currency);
  const named = Math.round(plan.price * 10 ** currencyExponent(currency));
  if (!amounts.some(({ amount }) => amount === named)) return undefined;
  // Two prices side by side are the one for each month and the lower one for a year in advance.
  const amount = Math.max(...amounts.map((found) => found.amount));
  // "$10/month $9/month paid annually" has a price for each month. "$9/month billed annually", alone or with its $108, has none.
  const lowest = Math.min(...amounts.map((found) => found.amount));
  if (YEAR.test(quote) && (amount === lowest || amount > lowest * 2)) return undefined;
  const monthly = MONTH.test(quote);
  if (monthly && amountsIn(text).some((found) => found.currency === currency && found.amount === amount * 12)) return undefined;
  const name = flat(plan.name).replace(/^#+\s*/, "");
  const each = EACH.exec(quote)?.[1]?.toLowerCase();
  const title = name && text.toLowerCase().includes(name.toLowerCase()) ? name : siteName;
  return {
    title: each ? `${title} (per ${each})` : title,
    amount,
    currency,
    period: monthly ? "per_month" : "once",
    startsAt: Boolean(each) || FROM.test(quote),
  };
}
