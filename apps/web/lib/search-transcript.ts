import { parseLimit } from "./quote-desk";
import type { SearchBudget } from "./seller-search";
import { minorUnitDigits } from "./agent/offers";

export type SearchVoiceLanguage = "en-US" | "id-ID";
type SearchDraft = { text: string; budget?: SearchBudget };

const ONES = ["", "satu", "dua", "tiga", "empat", "lima", "enam", "tujuh", "delapan", "sembilan"];
const ENGLISH_ONES = [
  "",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
];
const ENGLISH_TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const UNITS: Record<string, SearchBudget["billingUnit"]> = {
  "per bulan": "per_month",
  "per malam": "per_night",
  "per jam": "per_hour",
  "per orang": "per_person",
  "per month": "per_month",
  "per night": "per_night",
  "per hour": "per_hour",
  "per person": "per_person",
};
const CURRENCY: Record<string, SearchBudget["currency"]> = {
  $: "USD",
  us$: "USD",
  usd: "USD",
  dollar: "USD",
  dollars: "USD",
  "€": "EUR",
  eur: "EUR",
  euro: "EUR",
  euros: "EUR",
  "£": "GBP",
  gbp: "GBP",
  pound: "GBP",
  pounds: "GBP",
  rp: "IDR",
  "rp.": "IDR",
  idr: "IDR",
  rupiah: "IDR",
};

/** An explicit currency overrides the selected default. No amount is converted between currencies. */
function currencyOf(value: string, fallback: SearchBudget["currency"]) {
  const input = value.trim().toLowerCase();
  const prefix = /^(us\$|\$|€|£|rp\.?|idr|usd|eur|gbp)(?=\s|\d)\s*/.exec(input);
  const remainder = prefix ? input.slice(prefix[0].length) : input;
  const suffix = /\s+(usd|eur|gbp|idr|dollars?|euros?|pounds?|rupiah)$/.exec(remainder);
  const before = prefix ? CURRENCY[prefix[1] ?? ""] : undefined;
  const after = suffix ? CURRENCY[suffix[1] ?? ""] : undefined;
  if (before && after && before !== after) return undefined;
  return { currency: before ?? after ?? fallback, digits: suffix ? remainder.slice(0, suffix.index) : remainder };
}

function amountInCurrency(digits: string, currency: SearchBudget["currency"]) {
  // Support European decimal commas where the separator pattern is explicit.
  if (currency === "EUR" && /^(?:\d+|\d{1,3}(?:\.\d{3})+),\d{1,2}$/.test(digits)) {
    return parseLimit(digits.replace(/\./g, "").replace(",", "."), currency);
  }
  return parseLimit(digits, currency);
}

export function searchAmount(value: string, fallback: SearchBudget["currency"]) {
  const price = currencyOf(value, fallback);
  if (!price) return "invalid";
  const amount = amountInCurrency(price.digits, price.currency);
  return typeof amount === "number" ? { amount, currency: price.currency } : amount;
}

/** A short Indonesian number before a scale, such as "seratus lima puluh ribu". */
function spokenNumber(words: string): number | undefined {
  const match = /^(?:(seratus|\w+ ratus)(?: |$))?(.*)$/.exec(words);
  if (!match) return undefined;
  const [, hundreds, rest] = match;
  const hundred = hundreds === "seratus" ? 1 : hundreds ? ONES.indexOf(hundreds.split(" ")[0] ?? "") : 0;
  if (hundred < 0) return undefined;
  if (rest === "sepuluh" || rest === "sebelas") return hundred * 100 + (rest === "sepuluh" ? 10 : 11);
  const tens = /^(\w+) (puluh|belas)(?: (\w+))?$/.exec(rest ?? "");
  if (!tens) {
    const one = ONES.indexOf(rest ?? "");
    return one < 0 ? undefined : hundred * 100 + one;
  }
  const [, digit, kind, tail] = tens;
  const base = ONES.indexOf(digit ?? "");
  const one = ONES.indexOf(tail ?? "");
  if (base < 1 || one < 0 || (kind === "belas" && tail)) return undefined;
  return hundred * 100 + (kind === "belas" ? 10 + base : base * 10 + one);
}

/** A dollar limit spoken as "one hundred and fifty dollars". */
function englishDollars(words: string): number | undefined {
  const [whole, rest] = words.replace(/-/g, " ").split(/ hundred(?: and)?(?: |$)/);
  if (whole === undefined) return undefined;
  const hundred = rest === undefined ? 0 : whole === "a" ? 1 : ENGLISH_ONES.indexOf(whole);
  if (rest !== undefined && (hundred < 1 || hundred > 9)) return undefined;
  const tail = rest ?? whole;
  const small = ENGLISH_ONES.indexOf(tail);
  if (small >= 0) return hundred * 100 + small;
  const [tens, one = "", extra] = tail.split(" ");
  const ten = ENGLISH_TENS.indexOf(tens ?? "");
  const last = ENGLISH_ONES.indexOf(one);
  return !extra && ten >= 2 && last >= 0 && last < 10 ? hundred * 100 + ten * 10 + last : undefined;
}

export function searchTranscript(transcript: string, fallback: SearchBudget["currency"] = "USD"): SearchDraft {
  const text = transcript.trim().replace(/[.!?]+$/, "");
  const request =
    /^(.+?)\s+(?:with a budget of|budget of|up to|under|at most|max(?:imum)?|(?:dengan )?anggaran(?: maksimal)?|budget(?: maksimal)?|maksimal|di bawah)\s+(.+)$/i.exec(
      text,
    );
  const [, need, constraint] = request ?? [];
  if (!need || !constraint) return { text };
  const value = constraint.toLowerCase().replace(/\s+/g, " ");
  const period = / (per (?:month|night|hour|person|bulan|malam|jam|orang))$/.exec(value);
  const price = currencyOf(period ? value.slice(0, period.index) : value, fallback);
  if (!price) return { text };
  const scale = / (ribu|juta|thousand|million)$/.exec(price.digits);
  const number = scale ? price.digits.slice(0, scale.index) : price.digits;
  const spoken = /^\d/.test(number) ? undefined : (englishDollars(number) ?? spokenNumber(number));
  const parsed = spoken === undefined ? amountInCurrency(number, price.currency) : spoken * 10 ** minorUnitDigits(price.currency);
  const factor = !scale ? 1 : scale[1] === "ribu" || scale[1] === "thousand" ? 1_000 : 1_000_000;
  const amount = typeof parsed === "number" ? parsed * factor : 0;
  if (!Number.isSafeInteger(amount) || amount <= 0) return { text };
  return { text: need, budget: { amount, currency: price.currency, billingUnit: UNITS[period?.[1] ?? ""] ?? "once" } };
}
