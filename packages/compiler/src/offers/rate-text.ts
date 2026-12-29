import {
  readBillingUnit,
  readPriceText,
  takeTaxWording,
  type PriceReading,
  type ReadPriceOptions,
  UNSUPPORTED_PERIOD,
} from "./price-text.js";

/** A price that counts for each piece, measure or year. It is only shown: an offer cannot hold it, so nobody can sign it. */
export interface RateReading {
  price: Pick<PriceReading, "priceType" | "amount" | "minAmount" | "maxAmount" | "tax">;
  /** What one price is for, for example `["user", "year"]`. Periods and people in English, everything else as the page says it. */
  per: string[];
}

const MEASURE = /^(\d{1,4})?\s?(m²|m2|m³|m3|cm|km|meter|metre|kg|kilo|gram|gr|g|ton|liter|litre|l|ml)$/i;
const NAMES: Array<[RegExp, string]> = [
  [/^(?:years?|yr|annum|tahun|thn)$/i, "year"],
  [/^(?:weeks?|wk|minggu)$/i, "week"],
  [/^(?:days?|hari)$/i, "day"],
  [/^(?:quarters?|triwulan)$/i, "quarter"],
  [/^(?:nights?|malam)$/i, "night"],
  [/^(?:hours?|hr|jam)$/i, "hour"],
  [/^(?:persons?|people|pax|orang|org)$/i, "person"],
];
const EACH_YEAR = /\s+(?:yearly|annually|tahunan)$/i;
const OTHER_MEANING =
  /(?<!\p{L})(?:first|next|pertama|awal|berikutnya|selanjutnya|promo|diskon|discount|hemat|save|off|from|mulai|dari|only|saja)(?!\p{L})/iu;
const MAX_UNIT = 24;

function unitName(raw: string): string | undefined {
  const text = raw.trim();
  const measure = MEASURE.exec(text);
  if (measure) {
    const unit = (measure[2] ?? "").toLowerCase().replace(/^m([23])$/, (_all, power: string) => (power === "2" ? "m²" : "m³"));
    return measure[1] && measure[1] !== "1" ? `${measure[1]} ${unit}` : unit;
  }
  if (!/^\p{L}+(?: \p{L}+)?$/u.test(text) || text.length > MAX_UNIT || OTHER_MEANING.test(text)) return undefined;
  const known = NAMES.find(([pattern]) => pattern.test(text))?.[1];
  if (known) return known;
  // A price per month is for the reader of offers. When that one refused it, there is a reason. "Tahun kedua" is not a year.
  const words = text.split(" ");
  const period = words.some((word) => UNSUPPORTED_PERIOD.test(word) || !["once", undefined, null].includes(readBillingUnit(word)));
  return period ? undefined : text.toLowerCase();
}

/** Reads "Rp 70.000/dudukan" and "$120 per year". Undefined for a price that an offer can hold, and for one that is not clear. */
export function readRateText(raw: string, options: ReadPriceOptions = {}): RateReading | undefined {
  const text = raw.replace(/\s+/g, " ").trim();
  if (readPriceText(text, options).priceType !== "quote_only") return undefined;
  const { tax, rest } = takeTaxWording(text);
  const plain = rest.trim();
  const each = EACH_YEAR.exec(plain);
  const cut = /(?<=[\p{L}\d-])\s*(?:\/|(?<!\p{L})per(?!\p{L}))/iu.exec(plain);
  const head = plain.slice(0, each?.index ?? cut?.index ?? 0);
  const units = each
    ? ["year"]
    : cut
      ? plain
          .slice(cut.index)
          .trim()
          .split(/\s*(?:\/|(?<!\p{L})per(?!\p{L}))\s*/iu)
          .slice(1)
      : [];
  const per = units.map(unitName);
  if (per.length === 0 || per.length > 2 || per.includes(undefined)) return undefined;
  const { priceType, billingUnit, amount, minAmount, maxAmount } = readPriceText(head, options);
  if (priceType === "quote_only" || billingUnit || (amount ?? minAmount)?.amount === 0) return undefined;
  return {
    price: { priceType, ...(amount ? { amount } : {}), ...(minAmount ? { minAmount } : {}), ...(maxAmount ? { maxAmount } : {}), tax },
    per: per.filter((unit) => unit !== undefined),
  };
}
