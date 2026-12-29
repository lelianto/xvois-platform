import type { Offer } from "@xvois/compiler";
import type { SitePage } from "@xvois/trust";
import { plainNumbers, tokenize, words } from "./words.js";

type Period = "day" | "week" | "month" | "year";

const PERIODS: Array<[Period, RegExp]> = [
  ["day", /\b(?:day|days|daily|hari|sehari|harian)\b/i],
  ["week", /\b(?:week|weeks|weekly|minggu|seminggu|mingguan)\b/i],
  ["month", /\b(?:mo|month|months|monthly|bulan|sebulan|bulanan)\b/i],
  ["year", /\b(?:yr|year|years|yearly|annual|annually|tahun|setahun|tahunan)\b/i],
];
const periodOf = (text: string) => PERIODS.find(([, pattern]) => pattern.test(text))?.[0];

/** What a price includes, such as "75 monitors per workspace". */
interface Amount {
  count: number;
  unit: string;
  period?: Period;
  /** The words of the seller. */
  quote: string;
}

/**
 * A piece of text that states an amount and nothing else. "Up to 10 monitors checked every minute" and "customers
 * exceeding 3,000 emails" say something else about the amount, so they do not count.
 */
const AMOUNT =
  /^(?:(?:up to|includes?|including|hingga|sampai|maksimal|termasuk|monitor|send|kirim) )?(\d+) (\p{L}+)(?: ?(?:\/|per |a |every )(?:workspace|account|team|akun|tim|day|week|month|mo|year|yr|hari|minggu|bulan|tahun)| included)?\.?$/iu;

/**
 * The amounts that a price includes. The approval of a price covers its name but not its description, so an amount from
 * the description counts only when an approved page states it too.
 */
export function statedAmounts(offer: Offer, pages: SitePage[]): Amount[] {
  const flat = (text: string) => text.replace(/\s+/g, " ");
  const approved = pages.map(({ text }) => flat(text));
  return [offer.title, ...(offer.description ?? "").split("\n")]
    .flatMap((line, index) =>
      flat(line)
        .split(/, | [·|] /)
        .map((piece) => ({ quote: piece.trim(), named: index === 0 })),
    )
    .flatMap(({ quote, named }) => {
      const [, count, noun = ""] = AMOUNT.exec(plainNumbers(quote)) ?? [];
      const unit = tokenize(noun)[0];
      if (!count || !unit || !(named || approved.some((text) => text.includes(quote)))) return [];
      const period = periodOf(quote);
      return [{ count: Number(count), unit, quote, ...(period ? { period } : {}) }];
    });
}

/** Words that ask which plan to take. Any other word is a condition that the amount alone does not meet. */
const FRAME = new Set(
  tokenize(
    "plan plans package packages tier price prices pricing cost costs much harga harganya biaya tarif berapa paket " +
      "pick choose best right suitable fit fits cover covers enough should recommend buy cheapest " +
      "cocok pas sesuai cukup butuh perlu pilih sebaiknya harus beli termurah send sending more than over above least lebih atas minimal " +
      "day daily hari sehari harian week weekly minggu seminggu month monthly bulan sebulan bulanan year yearly tahun setahun per every each",
  ),
);
const ASKS_PLAN = words(
  "plan plans package packages tier price prices pricing cost costs much need harga harganya biaya paket butuh perlu",
);
const MORE_THAN = /\b(?:more than|over|above|lebih dari|di atas)\s*$/i;
/** A number that is not a part of a price, a range, a date or a longer number. */
const COUNTED = /(?<![\d.,/$€£-]|\b(?:rp|idr|usd|eur|gbp)\s?)(\d+)((?:\s+\p{L}+){1,3})/giu;

export interface PlanFit {
  offer: Offer;
  quote: string;
  /** False when the amount is larger than every price states. The offer is then the largest. */
  covers: boolean;
  /** The question asks for nothing else. */
  complete: boolean;
  /** The buyer needs the amount every month, and the price buys it once. */
  paidOnce: boolean;
}

/** Whether an amount means the same span of time as the question. A price without a period says nothing about a day. */
function samePeriod(asked: Period | undefined, { period }: Amount, { price }: Offer): boolean {
  if (period === "day" || period === "week") return asked === period;
  if (!asked) return true;
  if (period) return asked === period;
  return asked === "month" && (price.billingUnit === "per_month" || price.billingUnit === "once");
}

/** Finds the price for "which plan do I need for 60 monitors?" by comparing numbers. It needs no model. */
export function findPlanFit(
  question: string,
  { offers, pages }: { offers: Offer[]; pages: SitePage[] },
  sellerWords: Set<string>,
): PlanFit | undefined {
  const plain = plainNumbers(question);
  const bare = /^\s*\d+\s+\p{L}+\s*\??\s*$/u.test(plain);
  if (!bare && !plain.split(/[^\p{L}]+/u).some((word) => ASKS_PLAN.has(word.toLowerCase()))) return undefined;
  const asked = periodOf(plain);
  const stated = offers
    .filter(({ price }) => price.amount)
    .flatMap((offer) => statedAmounts(offer, pages).map((amount) => ({ offer, amount })))
    .filter(({ offer, amount }) => samePeriod(asked, amount, offer));

  for (const { 0: match, 1: digits = "", 2: following = "", index } of plain.matchAll(COUNTED)) {
    const unit = tokenize(following).find((word) => stated.some(({ amount }) => amount.unit === word));
    if (!match || !unit) continue;
    const need = Number(digits) + (MORE_THAN.test(plain.slice(0, index)) ? 1 : 0);
    const same = stated.filter(({ amount }) => amount.unit === unit);
    const cost = ({ offer }: (typeof same)[number]) => offer.price.amount?.amount ?? 0;
    const alike = new Set(same.map(({ offer }) => `${offer.price.amount?.currency} ${offer.price.billingUnit}`)).size === 1;
    const enough = same
      .filter(({ amount }) => amount.count >= need)
      .sort((a, b) => (alike ? cost(a) - cost(b) : 0) || a.amount.count - b.amount.count);
    const chosen = enough[0] ?? same.reduce((most, item) => (item.amount.count > most.amount.count ? item : most));
    const numbers = tokenize(plain).filter((word) => /^\d+$/.test(word));
    const others = tokenize(plain).filter((word) => word !== unit && word !== digits && !FRAME.has(word) && !sellerWords.has(word));
    return {
      offer: chosen.offer,
      quote: chosen.amount.quote,
      covers: enough.length > 0,
      complete: others.length === 0 && numbers.length === 1,
      paidOnce: asked === "month" && !chosen.amount.period && chosen.offer.price.billingUnit === "once",
    };
  }
  return undefined;
}
