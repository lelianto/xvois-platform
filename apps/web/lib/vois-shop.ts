import type { Quote } from "@xvois/trust";
import { formatMoney } from "./quote-check";
import { searchTranscript } from "./search-transcript";
import type { SearchBudget } from "./seller-search";

export type VoisLanguage = "en" | "id";
export type VoisNeed = {
  product: string;
  /** The same product in other words, such as the buyer's own language. Any of them may match an offer. */
  alsoCalled?: string[];
  /** How many different sellers the buyer wants to see. */
  count?: number;
  pieces: number | null;
  grams: number | null;
  budget: SearchBudget | null;
  /** The buyer named an amount without a period, so an offer of any period may fit. */
  anyPeriod?: boolean;
  city: string | null;
  deadline: string | null;
};

export type VoisOffer = {
  kind: "catalog" | "website";
  id?: string;
  seller: string;
  domain: string;
  title: string;
  quantity: number;
  packGrams: number | null;
  currency: string;
  /** How often the price is paid, such as `per_month`. */
  period?: string;
  /** The seller names only its lowest price, so the real one can be higher. */
  startsAt?: true;
  items: number;
  shipping: number | null;
  tax: number | null;
  total: number | null;
  stock: "confirmed" | "listed" | "unknown";
  source: string;
  checkedAt: string;
  sponsored: boolean;
  quote?: Quote;
  handoff: string;
};

export type VoisResult = { need: VoisNeed; offers: VoisOffer[]; web: "ok" | "unavailable" | "limited" };

/** The most offers on the screen at once. */
export const MAX_OFFERS = 5;

export type VoisLine = { author: "buyer" | "vois"; text: string };

/** What one sentence of the buyer leads to. `say` is shown and, after a spoken sentence, also read aloud. */
export type VoisAnswer = {
  language: VoisLanguage;
  say: string;
  result?: VoisResult;
  /** Makes this offer the shown one. Counts from 1, in the order of the last result. */
  choose?: number;
  checkout?: true;
};

const PERIOD: Record<string, [en: string, id: string]> = {
  per_month: [" per month", " per bulan"],
  per_night: [" per night", " per malam"],
  per_hour: [" per hour", " per jam"],
  per_person: [" per person", " per orang"],
};

/** The known price of an offer, such as "from USD 49.00 per month". */
export function priceText(offer: VoisOffer, language: VoisLanguage): string {
  const amount = formatMoney({ amount: offer.total ?? offer.items, currency: offer.currency });
  const period = PERIOD[offer.period ?? ""]?.[language === "id" ? 1 : 0] ?? "";
  return `${offer.startsAt ? (language === "id" ? "mulai " : "from ") : ""}${amount}${period}`;
}

/** An offer as one sentence. Its price comes from here and never from a model. */
export function spokenChoice(offer: VoisOffer, language: VoisLanguage): string {
  const price = priceText(offer, language);
  if (language === "id")
    return `Pilihan saya ${offer.title} dari ${offer.seller}. ${offer.total === null ? "Harga barang" : "Total"} ${price}.`;
  return `My pick is ${offer.title} from ${offer.seller}. ${offer.total === null ? "Item price" : "Total"}: ${price}.`;
}

/** Every offer of a request for several, and how many are missing. */
export function spokenOffers({ need, offers }: VoisResult, language: VoisLanguage): string {
  const [first] = offers;
  if (!first) return "";
  if (!need.count || need.count < 2) return spokenChoice(first, language);
  const list = offers.map((offer) => `${offer.seller}, ${priceText(offer, language)}`).join("; ");
  const few = offers.length < need.count;
  if (language === "id") return `Saya menemukan ${offers.length} pilihan${few ? ` dari ${need.count} yang Anda minta` : ""}: ${list}.`;
  return `I found ${offers.length}${few ? ` of the ${need.count} you asked for` : ""}: ${list}.`;
}

export function voisLanguage(message: string, fallback: VoisLanguage): VoisLanguage {
  if (/\b(?:answer|reply|respond) in (?:indonesian|bahasa indonesia)\b|\b(?:jawab|balas)\s+(?:dalam )?bahasa indonesia\b/i.test(message))
    return "id";
  if (/\b(?:answer|reply|respond) in english\b|\b(?:jawab|balas)\s+(?:dalam )?bahasa inggris\b/i.test(message)) return "en";
  if (/\b(kopi|carikan|kirim|anggaran|juta|butuh|saya|tolong|layanan|maksimal|rupiah|belikan|mau)\b/i.test(message)) return "id";
  if (/\b(coffee|find|under|delivered|seller|outside|need|looking|service|buy)\b/i.test(message)) return "en";
  return fallback;
}

export const WAKE = /^\s*(?:hi|hai|hey)\s+(?:vois|voice)\b[\s,!.:]*/i;

export function gramsIn(text: string): number | null {
  const match = /\b(\d+(?:[.,]\d+)?)\s*(kg|kilograms?|g|grams?)\b/i.exec(text);
  if (!match?.[1]) return null;
  const amount = Number(match[1].replace(",", ".")) * (match[2]?.toLowerCase().startsWith("k") ? 1_000 : 1);
  return Number.isSafeInteger(amount) && amount > 0 && amount <= 1_000_000 ? amount : null;
}

export function understandVois(text: string, language: VoisLanguage): VoisNeed {
  const cityMatch =
    /(?:^|[\s,])(?:kirim ke|diantar ke|deliver(?:ed)? to|ship(?:ped)? to)\s+([^,.;]+?)(?=$|[,.;]|\s+(?:before|by|sebelum|paling lambat|under|budget|anggaran)\b)/i.exec(
      text,
    );
  const dateMatch = /\b(?:by|before|sebelum|paling lambat)\s+(\d{4}-\d{2}-\d{2}|tomorrow|today|besok|hari ini)\b/i.exec(text);
  const clean = text
    .replace(WAKE, "")
    .replace(cityMatch?.[0] || /$^/, "")
    .replace(dateMatch?.[0] || /$^/, "")
    .trim()
    .replace(/[,;]+$/, "");
  const draft = searchTranscript(clean.replace(/,\s*(?=(?:budget|anggaran)\b)/i, " "), language === "id" ? "IDR" : "USD");
  const grams = gramsIn(draft.text);
  const count = /\b(\d{1,4})\s+(?:pieces?|units?|packs?|items?|pcs|buah|paket|unit|bungkus)\b/i.exec(draft.text);
  const product = draft.text
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:kg|kilograms?|g|grams?|pieces?|units?|packs?|items?|pcs|buah|paket|bungkus)\b/gi, " ")
    .replace(/^(?:can you |please |tolong )*(?:find(?: me)?|carikan|cari|belikan|i need|saya (?:mau|butuh))\b\s*/i, "")
    .replace(/[\s,]+$/g, "")
    .trim();
  return {
    product,
    pieces: count?.[1] ? Number(count[1]) || null : null,
    grams,
    budget: draft.budget ?? null,
    city: cityMatch?.[1]?.trim().slice(0, 100) || null,
    deadline: dateMatch?.[1]?.trim() || null,
  };
}
