import type { PriceReading } from "./price-text.js";

/** Rules for price cards that show more numbers than the one price a buyer pays each month. They look at text pieces only. */

export type ReadPiece = (text: string) => PriceReading;

/** A price in a card: its place among the pieces, and its text joined with the unit next to it. */
export interface PricedPiece {
  index: number;
  text: string;
}

/** Says that a longer term is cheaper. The totals of those terms say the same in numbers. */
const LONGER_TERM_SAVING = /^pay\s+(?:yearly|annually)\s+and\s+save\b/i;
const TERM_TOTAL = /^(.*\d)\s+(?:for|untuk)\s+(\d{1,2})\s+(?:months|bulan)$/i;

export interface MonthNextToTerms {
  /** The pieces without the prices for longer terms. */
  pieces: string[];
  /** The highest price per month of a longer term. The price for a single month has to be above it. */
  above: number;
}

/**
 * Takes prices such as "$5 per month, $60 for 12 months" out of a card, so the price for one month at a time is left.
 * Undefined when the card has no such totals, and null when a total does not belong to the price before it.
 */
export function withoutLongerTerms(pieces: readonly string[], read: ReadPiece): MonthNextToTerms | undefined | null {
  const rest: string[] = [];
  let above = 0;
  let found = false;
  for (const piece of pieces) {
    const match = TERM_TOTAL.exec(piece);
    const total = match && read(match[1] ?? "").amount;
    const months = Number(match?.[2]);
    if (!total || months < 2) {
      rest.push(piece);
      continue;
    }
    found = true;
    let at = rest.length - 1;
    while (at >= 0 && !read(rest[at] ?? "").amount) at -= 1;
    const month = read(rest[at] ?? "").amount;
    // The price per month is rounded, so the total may differ by half a unit for every month.
    if (!month || month.currency !== total.currency || Math.abs(month.amount * months - total.amount) > months / 2) return null;
    above = Math.max(above, month.amount);
    rest.splice(at);
  }
  return found ? { pieces: rest.filter((piece) => !LONGER_TERM_SAVING.test(piece)), above } : undefined;
}

const PER_MONTH = /(?:\/|\bper\b)\s*(?:mo(?:nth)?|bulan|bln)\b/i;
const FOR_A_YEAR = /\b(?:billed|paid|paying|ditagih|dibayar)\s+(?:annually|yearly|tahunan)\b/i;
const BY_MONTH =
  /((?:[A-Z]{0,3}[$€£]|Rp\.?)\s?\d[\d.,]*)\s+(?:(?:if|when|jika)\s+)?(?:billed|paid|ditagih|dibayar)\s+(?:monthly|bulanan)\b/i;

/** "Per user/month if billed annually ($6 billed monthly)" names the monthly price itself. */
export function monthlyAlternative(pieces: readonly string[], read: ReadPiece): { reading: PriceReading; piece: string } | undefined {
  const piece = pieces.find((item) => FOR_A_YEAR.test(item) && BY_MONTH.test(item) && PER_MONTH.test(item));
  const reading = piece ? read(BY_MONTH.exec(piece)?.[1] ?? "") : undefined;
  return piece && reading?.amount ? { reading: { ...reading, billingUnit: "per_month" }, piece } : undefined;
}

const DISCOUNT_LABEL = /^(?:(?:diskon|hemat|save|discount)\s+|[-–−]\s?)(\d{1,2})\s*%$|^(\d{1,2})\s*%\s*off$/i;
const SHORT_LIVED =
  /\bfirst\s+(?:\d+\s+)?(?:months?|year)\b|\b(?:bulan|tahun|kontrak)\s+pertama\b|\bintroductory\b|\brenews?\b|\bperpanjangan\b|\bnew customers?\b|\b(?:pelanggan|pengguna) baru\b/i;

/**
 * Finds a former price in "Rp 25.000, Diskon 40%, Rp 15.000 /bln". The percentage has to fit both prices, only the new one
 * names a unit, and nothing in the card may say that the discount ends.
 */
export function formerPrice(pieces: readonly string[], priced: readonly PricedPiece[], read: ReadPiece): PricedPiece | undefined {
  if (pieces.some((piece) => SHORT_LIVED.test(piece))) return undefined;
  return priced.find((before) => {
    const label = DISCOUNT_LABEL.exec(pieces[before.index + 1] ?? "");
    const after = priced.find(({ index }) => index === before.index + 2 || index === before.index + 3);
    if (!label || !after) return false;
    const old = read(before.text);
    const now = read(after.text);
    if (!old.amount || old.billingUnit || !now.amount || !now.billingUnit || old.amount.currency !== now.amount.currency) return false;
    const percent = (1 - now.amount.amount / old.amount.amount) * 100;
    return percent > 0 && Math.abs(percent - Number(label[1] ?? label[2])) <= 1.5;
  });
}

const FOOTNOTE_MARK = /\s*([*†‡])\1*\s*$/;

/** "for the first 3 months" on its own is about the price. "Free domain for the first year" is about an extra. */
export const endsAfterStart = (piece: string): boolean =>
  /^(?:for\s+)?(?:the\s+|your\s+)?first\s+(?:\d+\s+)?(?:months?|years?)\b|^(?:(?:untuk|selama)\s+)?(?:\d+\s+)?(?:bulan|tahun)\s+pertama\b/i.test(
    piece,
  );

export const hasFootnoteMark = (text: string): boolean => FOOTNOTE_MARK.test(text);

/** The mark at the end of a price, and every note on the page that starts with it. */
export function footnotesOf(text: string, page: readonly string[]): { text: string; notes: string[] } | undefined {
  const mark = FOOTNOTE_MARK.exec(text)?.[1];
  if (!mark) return undefined;
  const notes = page.flatMap((piece, index) => {
    if (!piece.startsWith(mark)) return [];
    const note = piece.replace(/^[*†‡\s]+/, "") || (page[index + 1] ?? "");
    return note ? [note] : [];
  });
  return { text: text.replace(FOOTNOTE_MARK, ""), notes };
}

/** What comes with a plan is not its price: "$ 5 included AI credits", "plugins worth $50". */
export const isAllowance = (piece: string): boolean =>
  /\b(?:worth|valued at|senilai)\s+(?:[A-Z]{0,3}[$€£]|Rp\b|IDR\b|USD\b)|\bincluded\b.*\bcredits?\b|\bcredits?\s+included\b|\btermasuk\b.*\bkredit\b/i.test(
    piece,
  );

/** "mulai dari 1.000 kontak" next to a price: more of it costs more. */
export const startsAtQuantity = (text: string): boolean =>
  /(?:^|\s)(?:mulai(?:\s+dari)?|starting\s+(?:at|from))\s+\d[\d.,]*\s+\p{L}/iu.test(text);

const PLAN_WORD = /\b(?:paket|plan)\b/i;
const LIMIT = /^(?:up to|hingga|sampai|maksimal)\s+\d[\d.,]*\s*\p{L}/iu;
const BARE_QUANTITY = /^\d[\d.,]*\+?\s*\p{L}*$/u;

export const isPlanName = (name: string): boolean => PLAN_WORD.test(name) || /^(?:free|gratis)$/i.test(name);

/**
 * The name of a price without a heading. Only one short text in front of the price, or a text that calls itself a plan, is
 * clear enough. A price with nothing in front can be named by its limit.
 */
export function nameBeforePrice(pieces: readonly string[], priceAt: number, isOther: (piece: string) => boolean): string | undefined {
  const short = pieces
    .slice(0, priceAt)
    .filter((piece) => piece.length <= 30 && piece.split(" ").length <= 4 && /\p{L}/u.test(piece) && !isOther(piece));
  const name = short.find((piece) => PLAN_WORD.test(piece)) ?? (short.length === 1 ? short[0] : undefined);
  if (name) return BARE_QUANTITY.test(name) ? undefined : name;
  if (priceAt > 0 && pieces.slice(0, priceAt).some((piece) => /\p{L}/u.test(piece) && !isOther(piece))) return undefined;
  return pieces.slice(priceAt + 1, priceAt + 4).find((piece) => LIMIT.test(piece) && piece.length <= 60);
}
