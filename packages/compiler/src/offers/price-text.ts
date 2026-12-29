import type { BillingUnit, Money, OfferTax, PriceType } from "./schema.js";

/**
 * Reads price text. The reader understands a small vocabulary and refuses everything else: a text it does
 * not fully understand becomes `quote_only`, because a wrong price is worse than a missing one.
 */

const ZERO_DECIMAL_CURRENCIES = new Set([
  "BIF",
  "CLP",
  "DJF",
  "GNF",
  "IDR",
  "ISK",
  "JPY",
  "KMF",
  "KRW",
  "PYG",
  "RWF",
  "UGX",
  "UYI",
  "VND",
  "VUV",
  "XAF",
  "XOF",
  "XPF",
]);
const THREE_DECIMAL_CURRENCIES = new Set(["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"]);
/** Four-decimal units are too rare to support, so their prices are refused. */
const UNSUPPORTED_CURRENCIES = new Set(["CLF", "UYW"]);
const KNOWN_CURRENCIES = new Set(Intl.supportedValuesOf("currency"));

/** Number of decimal digits in the minor unit of an ISO 4217 currency. */
export function currencyExponent(currency: string): number {
  if (ZERO_DECIMAL_CURRENCIES.has(currency)) return 0;
  if (THREE_DECIMAL_CURRENCIES.has(currency)) return 3;
  return 2;
}

export function isSupportedCurrency(currency: string): boolean {
  return KNOWN_CURRENCIES.has(currency) && !UNSUPPORTED_CURRENCIES.has(currency);
}

function toMinorUnits(integerDigits: string, fractionDigits: string, exponent: number): number | undefined {
  // Digits below the minor unit would need rounding, and a rounded price is not the price on the page.
  if (/[1-9]/.test(fractionDigits.slice(exponent))) return undefined;
  const minor = Number(`${integerDigits}${fractionDigits.slice(0, exponent).padEnd(exponent, "0")}`);
  return Number.isSafeInteger(minor) ? minor : undefined;
}

/**
 * Parses a displayed number into integer minor units for the given exponent. Returns undefined when the
 * reading is ambiguous. A single separator followed by exactly three digits is a thousands separator
 * ("1.500" and "1,500" are 1500), except for three-decimal currencies, where both readings are valid.
 */
export function parseAmountText(raw: string, exponent: number): number | undefined {
  const cleaned = raw.replace(/[^\d.,]/g, "");
  if (/^\d+$/.test(cleaned)) return toMinorUnits(cleaned, "", exponent);

  const grouped = /^([1-9]\d{0,2})(?:([.,])\d{3})(?:\2\d{3})*(?:([.,])(\d+))?$/.exec(cleaned);
  if (grouped && grouped[2] !== grouped[3]) {
    const [, , group = "", decimal, fraction = ""] = grouped;
    const integerPart = decimal ? cleaned.slice(0, cleaned.lastIndexOf(decimal)) : cleaned;
    const groups = integerPart.split(group);
    if (!decimal && groups.length === 2 && exponent === 3) return undefined;
    return toMinorUnits(groups.join(""), fraction, exponent);
  }

  const decimal = /^(\d+)[.,](\d+)$/.exec(cleaned);
  if (!decimal) return undefined;
  const [, integerPart = "", fraction = ""] = decimal;
  if (fraction.length > exponent) {
    // "99000.00" is a whole-unit price written with cents. "Rp 99.00" is more likely a cut-off number.
    if (exponent > 0 || Number(integerPart) < 1000 || fraction.length > 2) return undefined;
  }
  return toMinorUnits(integerPart, fraction, exponent);
}

/** Parses a schema.org number, where "." is always the decimal mark. */
export function parseMachineAmount(raw: string, exponent: number): number | undefined {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(raw.trim());
  if (!match) return undefined;
  const [, integerPart = "", fraction = ""] = match;
  // Three digits after the dot in a two-decimal currency is a thousands separator used by mistake.
  if (fraction.length > Math.max(exponent, 2)) return undefined;
  return toMinorUnits(integerPart, fraction, exponent);
}

const DOLLAR_CURRENCIES = new Set(["USD", "AUD", "CAD", "SGD", "HKD", "NZD", "TWD", "MXN"]);
const YEN_CURRENCIES = new Set(["JPY", "CNY"]);
/** Written with a decimal dot at home, so "$49.999" is a mistake or a fuel price, not a clear 49,999. */
const DECIMAL_DOT_CURRENCIES = new Set([...DOLLAR_CURRENCIES, "GBP", "INR", "MYR", "THB", "PHP", "CNY"]);

const CURRENCY_MENTIONS: Array<[RegExp, string]> = [
  [/\bUS\s?\$/gi, "USD"],
  [/\b(?:SG|S)\$/gi, "SGD"],
  [/\b(?:AU|A)\$/gi, "AUD"],
  [/\b(?:CA|C)\$/gi, "CAD"],
  [/\bHK\$/gi, "HKD"],
  [/\bNZ\$/gi, "NZD"],
  [/\bNT\$/gi, "TWD"],
  [/\bMX\$/gi, "MXN"],
  [
    /(?<![a-z])(USD|IDR|EUR|GBP|SGD|MYR|JPY|AUD|CAD|CHF|CNY|HKD|THB|VND|PHP|INR|KRW|NZD|SAR|AED|KWD|BHD|OMR|JOD|TND|TWD|MXN|BRL|SEK|NOK|DKK|PLN|ZAR|QAR)(?![a-z])/gi,
    "",
  ],
  [/(?<![a-z])Rp(?![a-z])\.?/gi, "IDR"],
  [/(?<![a-z])rupiah(?![a-z])/gi, "IDR"],
  [/(?<![A-Za-z])RM(?=\s*\d)/g, "MYR"],
  [/€|(?<![a-z])euros?(?![a-z])/gi, "EUR"],
  [/(?<![a-z])£/gi, "GBP"],
  [/₹/g, "INR"],
  [/₩/g, "KRW"],
  [/₫/g, "VND"],
  [/฿/g, "THB"],
  [/₱/g, "PHP"],
];

interface CurrencyReading {
  currency?: string;
  /** True when the text itself names a currency. */
  mentioned: boolean;
  /** Text without its currency marks. */
  rest: string;
}

/** `declared` is a currency stated outside the text, such as JSON-LD `priceCurrency`. */
function readCurrency(raw: string, declared: string | undefined, dollarCurrency: string | undefined): CurrencyReading {
  const found = new Set<string>();
  let rest = raw;
  for (const [pattern, currency] of CURRENCY_MENTIONS) {
    rest = rest.replace(pattern, (match, code: unknown) => {
      found.add(currency || String(typeof code === "string" ? code : match).toUpperCase());
      return " ";
    });
  }
  // A shared symbol names a family. A letter in front of it is a currency this reader does not know.
  let family: Set<string> | undefined;
  if (/(?<![a-z])\$/i.test(rest)) family = DOLLAR_CURRENCIES;
  if (/¥/.test(rest)) family = family ? new Set() : YEN_CURRENCIES;
  rest = rest.replace(/(?<![a-z])\$|¥/gi, " ");
  if (/[$£]/.test(rest)) return { mentioned: true, rest };

  const mentioned = found.size > 0 || family !== undefined;
  if (declared) found.add(declared);
  if (found.size > 1) return { mentioned, rest };
  const [named] = found;
  if (family) {
    if (named) return family.has(named) ? { currency: named, mentioned, rest } : { mentioned, rest };
    const fallback = family === DOLLAR_CURRENCIES ? dollarCurrency : undefined;
    return { ...(fallback ? { currency: fallback } : {}), mentioned, rest };
  }
  return { ...(named ? { currency: named } : {}), mentioned, rest };
}

/** Detects the one currency named by an ISO 4217 code or a symbol. Conflicting or shared marks give undefined. */
export function detectCurrency(raw: string, dollarCurrency: string | undefined = "USD"): string | undefined {
  return readCurrency(raw, undefined, dollarCurrency).currency;
}

const TAX_WORD = String.raw`(?:(?:applicable|all|any|local|sales|government)\s+)*(?:vat|gst|hst|sst|ppn|pb1|pajak|tax(?:es)?)(?![a-z])`;
const RATE = String.raw`\(?\s*(\d{1,2}(?:[.,]\d{1,2})?)\s*%\s*\)?`;
const EXCLUDED_WORD = String.raw`(?:\+|(?<![a-z])(?:plus|before|without|ex\.?|exc\.?|excl\.?|excludes?|excluding|exclusive\s+of|not\s+incl(?:\.|uded|uding)?|belum\s+(?:termasuk|include)|tidak\s+termasuk|di\s*luar)(?![a-z]))`;
const INCLUDED_WORD = String.raw`(?<![a-z])(?:with|inc\.?|incl\.?|includes?|including|inclusive\s+of|(?:sudah\s+)?(?:termasuk|include))(?![a-z])`;
const EXCLUDED_TAX = [
  new RegExp(`\\(?\\s*${EXCLUDED_WORD}\\s*(?:${RATE}\\s*)?${TAX_WORD}\\s*(?:${RATE})?\\s*\\)?`, "gi"),
  new RegExp(
    `\\(?\\s*(?<![a-z])${TAX_WORD}\\s*(?:${RATE}\\s*)?(?:is\\s+|are\\s+)?(?:not\\s+included|excluded|exclusive|extra|(?:belum|tidak)\\s+termasuk)(?![a-z])\\s*\\)?`,
    "gi",
  ),
];
const INCLUDED_TAX = [
  new RegExp(`\\(?\\s*${INCLUDED_WORD}\\s*(?:${RATE}\\s*)?${TAX_WORD}\\s*(?:${RATE})?\\s*\\)?`, "gi"),
  new RegExp(
    `\\(?\\s*(?<![a-z])${TAX_WORD}\\s*(?:${RATE}\\s*)?(?:is\\s+|are\\s+)?(?:included|inclusive|incl\\.?|(?:sudah\\s+)?termasuk)(?![a-z])\\s*\\)?`,
    "gi",
  ),
];

/** Two statements about the same price. Statements that disagree leave the tax unknown. */
export function mergeTax(a: OfferTax, b: OfferTax): OfferTax {
  if (a.treatment === "unknown") return b.treatment === "unknown" ? a : b;
  if (b.treatment === "unknown") return a;
  if (a.treatment !== b.treatment) return { treatment: "unknown" };
  if (a.ratePercent !== undefined && b.ratePercent !== undefined && a.ratePercent !== b.ratePercent) return { treatment: a.treatment };
  const ratePercent = a.ratePercent ?? b.ratePercent;
  return { treatment: a.treatment, ...(ratePercent !== undefined ? { ratePercent } : {}) };
}

/** Takes tax wording such as "+ PPN 11%" or "VAT included" out of a text. */
export function takeTaxWording(raw: string): { tax: OfferTax; rest: string } {
  let tax: OfferTax = { treatment: "unknown" };
  let rest = raw;
  const take = (patterns: RegExp[], treatment: "included" | "excluded") => {
    for (const pattern of patterns) {
      rest = rest.replace(pattern, (_match, before: unknown, after: unknown) => {
        const rate = [before, after].find((value): value is string => typeof value === "string");
        tax = mergeTax(tax, { treatment, ...(rate ? { ratePercent: Number(rate.replace(",", ".")) } : {}) });
        return " ";
      });
    }
  };
  take(EXCLUDED_TAX, "excluded");
  take(INCLUDED_TAX, "included");
  return { tax, rest };
}

const UNIT_WORDS: Array<[RegExp, BillingUnit]> = [
  [/^(?:nights?|nightly|malam)$/, "per_night"],
  [/^(?:hours?|hourly|hr|jam)$/, "per_hour"],
  [/^(?:persons?|people|pax|guests?|orang|org|tamu)$/, "per_person"],
  [/^(?:months?|monthly|mo|mth|mon|bulan|bulanan|bln)$/, "per_month"],
  [/^(?:one[- ]?time|once|sekali|items?|units?|piece|pcs|buah|pack|package|paket|each|ea|c62)$/, "once"],
];
const UNIT_PHRASE =
  /(?:(?:billed|paid|charged|ditagih|dibayar)\s+)?(?:(?:\/|(?<![a-z])(?:per|a|an|each|every|setiap|tiap)(?![a-z]))\s*)?(?<![a-z])(nights?|nightly|malam|hours?|hourly|hr|jam|persons?|people|pax|guests?|orang|org|tamu|months?|monthly|mo|mth|mon|bulanan|bulan|bln|one[- ]?time|once|sekali|items?|units?|piece|pcs|buah|package|pack|paket|each|ea|c62)(?![a-z])(?:\s+(?:payment|purchase|bayar|only|saja))?/gi;

function billingUnitOf(word: string): BillingUnit | undefined {
  const lower = word.toLowerCase();
  return UNIT_WORDS.find(([pattern]) => pattern.test(lower))?.[1];
}

/** Takes billing units out of a text. `conflict` means the price depends on more than one unit. */
function takeUnits(raw: string): { unit?: BillingUnit; conflict: boolean; rest: string } {
  const units = new Set<BillingUnit>();
  const rest = raw.replace(UNIT_PHRASE, (_match, word: string) => {
    const unit = billingUnitOf(word);
    if (unit) units.add(unit);
    return " ";
  });
  const [unit] = units;
  return { ...(unit ? { unit } : {}), conflict: units.size > 1, rest };
}

const ONLY_PUNCTUATION = /^[\s.,:;()|]*$/;

/** Reads a text that names only a billing unit ("per night", "MON"). Returns null when it names something else. */
export function readBillingUnit(raw: string): BillingUnit | undefined | null {
  const { unit, conflict, rest } = takeUnits(raw.trim());
  if (conflict || !ONLY_PUNCTUATION.test(rest)) return null;
  return unit;
}

/** Words for billing periods the offer schema cannot express. */
export const UNSUPPORTED_PERIOD =
  /(?<![a-z])(?:years?|yearly|yr|annual|annually|annum|tahun|tahunan|thn|weeks?|weekly|wk|minggu|mingguan|days?|daily|hari|harian|quarter|quarterly|triwulan)(?![a-z])/i;

export interface ReadPriceOptions {
  /** Currency declared outside the text, such as JSON-LD `priceCurrency`. */
  declaredCurrency?: string;
  /** Meaning of a bare "$" on this page. `null` when the page's country uses another dollar. */
  dollarCurrency?: string | null;
  /** The text comes from a field where "." is the decimal mark, so "1.500" without a symbol is ambiguous. */
  dotIsDecimal?: boolean;
}

export interface PriceReading {
  priceType: PriceType;
  amount?: Money;
  minAmount?: Money;
  maxAmount?: Money;
  /** Set only when the text names a unit. */
  billingUnit?: BillingUnit;
  tax: OfferTax;
  /** Why the text has no usable price. Set only with `quote_only`. */
  refusal?: string;
}

const MAX_PRICE_TEXT = 160;
const NUMBER = /\d(?:[\d.,]*\d)?/g;
const FROM_WORDS = /(?<![a-z])(?:(?:starting|starts?)(?:\s+(?:from|at))?|from|mulai(?:\s+dari)?|dari)(?![a-z])/gi;
const PLAIN_WORDS = /(?<![a-z])(?:price|harga(?:nya)?|tarif|cost|biaya|only|just|hanya|cuma|now|sekarang|total)(?![a-z])/gi;
const RANGE = /#\s*(?:[-–—]|(?<![a-z])(?:to|until|hingga|sampai|sd)(?![a-z])|s\/d)\s*#/i;

/** Reads one displayed price. Any word, symbol, or number it does not understand refuses the price. */
export function readPriceText(raw: string, options: ReadPriceOptions = {}): PriceReading {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  const wording = takeTaxWording(collapsed);
  const refuse = (refusal: string): PriceReading => ({ priceType: "quote_only", tax: wording.tax, refusal });
  if (collapsed.length > MAX_PRICE_TEXT) return refuse("the price text is too long");
  if (!/\d/.test(wording.rest)) return refuse("there is no number");

  const dollarCurrency = options.dollarCurrency === undefined ? "USD" : (options.dollarCurrency ?? undefined);
  const { currency, mentioned, rest: withoutCurrency } = readCurrency(wording.rest, options.declaredCurrency, dollarCurrency);
  if (!currency || !isSupportedCurrency(currency)) return refuse("the currency is not clear");
  const exponent = currencyExponent(currency);

  const amounts: Array<{ value: number; multiplied: boolean }> = [];
  let skeleton = "";
  let cursor = 0;
  for (const match of withoutCurrency.matchAll(NUMBER)) {
    const token = match[0];
    const before = withoutCurrency.slice(cursor, match.index);
    let end = match.index + token.length;
    if (/[a-z.,]$/i.test(before)) return refuse("a number is attached to other characters");
    let value: number | undefined;
    const suffix = /^\s*(rb|ribu|jt|juta)(?![a-z])/i.exec(withoutCurrency.slice(end));
    if (suffix) {
      // "1,275 juta" could be 1.275 million or 1,275 million, so only short decimals are read.
      if (currency !== "IDR" || !/^\d{1,4}(?:[.,]\d{1,2})?$/.test(token)) return refuse("the multiplier is not clear");
      const [whole = "", fraction = ""] = token.split(/[.,]/);
      const power = /^r/i.test(suffix[1] ?? "") ? 3 : 6;
      value = Number(`${whole}${fraction.padEnd(power, "0")}`);
      end += suffix[0].length;
    } else {
      const dotMayBeDecimal = DECIMAL_DOT_CURRENCIES.has(currency) || (options.dotIsDecimal === true && !mentioned);
      if (dotMayBeDecimal && /^\d{1,3}\.\d{3}$/.test(token)) return refuse("the number format is not clear");
      value = parseAmountText(token, exponent);
    }
    const dash = /^,[-–—](?!\s*\d)/.exec(withoutCurrency.slice(end));
    if (dash) end += dash[0].length;
    if (value === undefined || !Number.isSafeInteger(value)) return refuse("the number format is not clear");
    if (/^[a-z]/i.test(withoutCurrency.slice(end))) return refuse("a number is attached to other characters");
    amounts.push({ value, multiplied: suffix !== null });
    skeleton += `${before}#`;
    cursor = end;
  }
  skeleton += withoutCurrency.slice(cursor);

  const [first, second, ...others] = amounts;
  if (!first || others.length > 0) return refuse("there is more than one number");
  if (second) {
    if (!RANGE.test(skeleton)) return refuse("there is more than one number");
    if (first.multiplied !== second.multiplied) return refuse("the multiplier is not clear");
    if (first.value > second.value) return refuse("the range goes down");
    skeleton = skeleton.replace(RANGE, "#");
  }

  const startsFrom = skeleton.search(FROM_WORDS) >= 0;
  const units = takeUnits(skeleton.replace(FROM_WORDS, " ").replace(PLAIN_WORDS, " "));
  if (units.conflict) return refuse("the price depends on more than one unit");
  if (!ONLY_PUNCTUATION.test(units.rest.replace("#", ""))) return refuse("the text says more than a price");

  const base = { ...(units.unit ? { billingUnit: units.unit } : {}), tax: wording.tax };
  const money = (amount: number): Money => ({ amount, currency });
  if (second && second.value > first.value) {
    return { priceType: "range", minAmount: money(first.value), maxAmount: money(second.value), ...base };
  }
  return startsFrom
    ? { priceType: "from", minAmount: money(first.value), ...base }
    : { priceType: "fixed", amount: money(first.value), ...base };
}
