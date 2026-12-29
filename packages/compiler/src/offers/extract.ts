import * as cheerio from "cheerio";
import { XvoisError } from "@xvois/shared";
import type { EvidenceReference } from "../capability-ir/schema.js";
import {
  endsAfterStart,
  footnotesOf,
  formerPrice,
  hasFootnoteMark,
  isAllowance,
  isPlanName,
  monthlyAlternative,
  nameBeforePrice,
  startsAtQuantity,
  withoutLongerTerms,
} from "./card-terms.js";
import { mergeTerms, NO_TERMS, readLocalTerms, readPriceTerms, type PriceTerms } from "./price-terms.js";
import {
  currencyExponent,
  detectCurrency,
  isSupportedCurrency,
  mergeTax,
  parseMachineAmount,
  readBillingUnit,
  readPriceText,
  UNSUPPORTED_PERIOD,
  type PriceReading,
} from "./price-text.js";
import { type RateReading, readRateText } from "./rate-text.js";
import {
  type AvailabilityState,
  type BillingUnit,
  type Money,
  OFFERS_SCHEMA_VERSION,
  type Offer,
  type OfferKind,
  type OfferPrice,
  type OfferTax,
  parseOffer,
} from "./schema.js";

export const DEFAULT_OFFER_TTL_SECONDS = 86_400;
export const DEFAULT_MAX_OFFERS = 500;

const MAX_JSONLD_NODES = 1000;
const MAX_JSONLD_DEPTH = 16;

/** Dollar currencies by country code, for pages where a bare "$" does not mean US dollars. */
const LOCAL_DOLLAR_REGIONS = new Set(["au", "ca", "nz", "sg", "hk", "tw", "mx", "ar", "cl", "uy"]);

const PRICE_HEADER = /price|harga|tarif|cost|rate|biaya|fee|amount/i;
const TITLE_HEADER = /item|name|title|product|produk|layanan|service|room|kamar|package|paket|description|deskripsi|\bplan\b/i;
const AVAILABILITY_HEADER = /stock|availability|status|stok|tersedia|ketersediaan/i;
const UNIT_HEADER = /^unit$|^satuan$|\bper\b/i;
/** A column that shows a former price or a saving. */
const OLD_PRICE_HEADER = /\b(old|was|before|original|list|normal|lama|awal|coret|save|saving|savings|hemat|discount|diskon)\b/i;
/** What somebody earned or sold is not what a buyer pays. */
const EARNED_HEADER = /\b(revenue|earnings|income|profit|sales|mrr|arr|pendapatan|penjualan|omzet|laba)\b/i;
/** The same for a row, such as "Annual gross revenue" in an example. "Revenue plan" is still a plan. */
const EARNED_ROW =
  /\b(?:annual|yearly|monthly|gross|net|estimated|total)\s+(?:\p{L}+\s+){0,2}(?:revenue|earnings|income|profit)\b|\b(?:pendapatan|omzet|laba)\s+(?:bulanan|tahunan|kotor|bersih)\b/iu;
/** A page about other sellers. Its tables hold their prices too. */
const ABOUT_OTHERS = /\/(?:compare|comparisons?|vs|versus|alternatives?|alternatif|perbandingan)(?:\/|$)|-vs-|-alternatives?(?:\/|$)/i;
/** A place where others sell. */
const OTHERS_SELL = /\/(?:marketplace|app-?store|directory)(?:\/|$)/i;
/** What a payment or a payout costs is a condition of the service and nothing that somebody orders. */
const FEE_TABLE =
  /\b(?:transaction|processing|payment|payout|withdrawal|transfer)\s+(?:fees?|costs?|charges?)\b|\bbiaya\s+(?:transaksi|admin\p{L}*|transfer|penarikan|pencairan|pembayaran)\b/iu;
/** Text about something else than what is for sale here. Cards and tables in it are examples, or the pay of a job. */
const NO_SHOP =
  /\/(?:docs?|documentation|blog|recipes|integrations?|careers?|jobs?|lowongan|karir|karier|customers?|case-stud(?:y|ies)|changelog|news|artikel)(?:\/|$)/i;
/** A table with one of these columns is a list of records. */
const RECORD_HEADER = /\b(?:customers?|invoices?|overdue|due date|order id|pelanggan|faktur|jatuh tempo)\b/i;
const MONTH_NAME = /^(?:jan|feb|mar|apr|may|mei|jun|jul|aug|agu|sep|oct|okt|nov|dec|des)\p{L}*(?:\s*[-–]\s*\p{L}+)?\s+\d{4}$/iu;
/** "0 hours+" and "1 GB+" name an open tier. Its rate is for one more, not for the tier. */
const OPEN_TIER = /^\d[\d.,]*\s*(?:[kmb]|rb|ribu|jt|juta)?\s*(?:\p{L}+\s*)?\+$/iu;
/** The name of a domain ending. Domains are paid for each year, also where the page does not say it. */
const DOMAIN_ENDING = /^(?:domain\s+)?\.[a-z]{2,}(?:\.[a-z]{2,})?(?:\s+[\d(].*)?$/i;
/** A page with one of these sells something that is paid again and again. */
const SELLS_SUBSCRIPTIONS =
  /(?:[$€£]|\bRp\.?)\s?\d[\d.,]*\s*(?:k|rb|ribu|jt|juta)?\s*(?:\/|per)\s*(?:mo|month|bulan|bln)\b|\b\d+\s*(?:rb|ribu)\s*\/\s*(?:bulan|bln)\b|\bbilled\s+(?:monthly|annually|yearly)\b|\b(?:paket|harga|biaya)\s+(?:ber)?langganan\b|\blangganan\s+(?:per\s?|)(?:bulanan|tahunan|bulan|tahun)\b/i;
/** "per 1 GB" in a row: the price is for that amount and not for the thing in the first column. */
const PER_AMOUNT = /^(?:per|\/)\s*\d/i;
/** A price, a unit, a currency or a discount in the place of a name. */
const NO_NAME =
  /^(?:(?:[A-Z]{0,3}\s?[$€£]|Rp\.?|IDR|USD|EUR)\s*(?:\d[\d.,]*\s*(?:[km]|rb|ribu|jt|juta)?)?\s*(?:(?:\/|per)\s*\p{L}+)?|(?:\/|per)\s*(?:mo|month|bulan|bln|year|yr|tahun|thn)|(?:diskon|hemat|save|discount)\s+\d{1,2}\s*%|\d{1,2}\s*%\s*off)$/iu;
/** A header that changes the meaning of its numbers in a way this extractor does not read. */
const SCALED_HEADER = /\b(thousands?|millions?|ribu|ribuan|juta|jutaan|miliar)\b|000|\b\d+\b|%/i;

const BOOKING_TYPES = new Set([
  "HotelRoom",
  "Accommodation",
  "LodgingBusiness",
  "Hotel",
  "Resort",
  "Event",
  "Reservation",
  "Apartment",
  "House",
  "Room",
]);

/** Usually sold by subscription, so a price without a period does not say how often it is paid. */
/** What is nearly always paid again and again. */
const REPEATING = /\b(?:software|saas|hosting|vps|ssl)\b/i;
const SOFTWARE_TYPES = new Set(["SoftwareApplication", "WebApplication", "MobileApplication", "WebAPI"]);
const PERIOD_WORDS =
  /\b(per month|monthly|per bulan|bulanan|subscription|subscribe|langganan|berlangganan|renews?|billed)\b|\/\s*(mo|month|bulan|bln)\b/i;
/** Credits that stay valid for a while are paid once, in advance. */
export const ONE_TIME_WORDS =
  /\b(one[- ]time|lifetime|pay once|sekali bayar|seumur hidup)\b|\b(?:credits?|kredit)\b.{0,20}\b(?:valid for|berlaku)\b/i;
export const PERIOD_NOT_CLEAR = "the billing period is not clear";

/** What a monthly price is for, when that is not the whole subscription. It goes into the title, so nobody reads it as the total. */
const SEAT_WORD = "(user|seat|member|agent|editor|licen[sc]e|workspace|account|monitor|outlet|cabang|pengguna|karyawan)s?";
const SEAT_RATE = new RegExp(
  String.raw`(?:\/|\b(?:per|each)\b)\s*${SEAT_WORD}\b|\b${SEAT_WORD}\s*(?=(?:\/|\bper\b)\s*(?:mo(?:nth)?|bulan|bln)\b)`,
  "i",
);
const SEAT_ON_PAGE = /(?:\bper|\/)\s*(?:user|seat|member)\b|\b(?:user|seat|member)\s*(?:\/|per)\s*mo(?:nth)?\b/i;
const YEAR_WORDS = /\b(?:years?|yearly|annual|annually|annum|tahun|tahunan)\b/i;
/** Many websites write the price for a year in advance per month. Read as a monthly price it would be too low. */
export const PAID_BY_YEAR = "the price is for a year in advance";
const YEAR_BILLING = /\b(?:billed|paid|charged|pay|ditagih|dibayar)\s+(?:annually|yearly|per year|a year|tahunan|per tahun)\b/i;
const ALL_BY_YEAR = new RegExp(`\\b(?:all|semua)\\s+(?:our\\s+)?(?:prices?|plans?|harga|paket)\\b.{0,30}${YEAR_BILLING.source}`, "i");
const YEAR_LABEL = /^(?:yearly|annual|annually|tahunan)$/i;
const MONTH_SWITCH = /^(?:(?:pay|billed)\s+)?(?:monthly|bulanan)(?:\s+billing)?$/i;
const YEAR_SWITCH = /^(?:(?:pay|billed)\s+)?(?:yearly|annual|annually|tahunan)(?:\s+billing)?$/i;
/** The same words also stand behind a price as its unit, so these are a switch only next to each other. */
const PER_MONTH_LABEL = /^per\s?(?:month|bulan)$/i;
const PER_YEAR_LABEL = /^per\s?(?:year|tahun)$/i;
const PAY_YEAR_SWITCH = /^pay\s+(?:yearly|annually)$/i;

export interface ExtractOffersOptions {
  /** Time the page was read. Defaults to now. Becomes `observedAt` on every offer. */
  now?: string;
  /** Lifetime of an extracted offer in seconds. Default 86400. */
  offerTtlSeconds?: number;
  /** Maximum offers kept per page. Default 500. */
  maxOffers?: number;
}

export interface ExtractedOffers {
  offers: Offer[];
  /** Plain deterministic notes about skipped or weakened items. */
  notes: string[];
  /** Absolute URLs of other language versions of the page, from `hreflang` links. */
  alternates: string[];
}

interface ExtractContext {
  url: string;
  observedAt: string;
  notes: string[];
  /** Currency of a bare "$" on this page, or null when the page's country has its own dollar. */
  dollarCurrency: "USD" | null;
  $: Page;
  /** All visible text of the page. Filled when it is first needed. */
  body?: string[];
  /** True on a page about prices that sells something for each month or year. Filled when it is first needed. */
  subscriptions?: boolean;
  /** The amounts that the page shows per month, each with its currency. Filled when it is first needed. */
  monthlyAmounts?: Map<string, ShownMonthly>;
}

/** What the page says around an amount per month. A seat of `undefined` stands for a price that names none. */
interface ShownMonthly {
  byYear: boolean;
  seats: Set<string | undefined>;
}

interface Candidate {
  adapter: "schema_org" | "page_table";
  sourceKey: string;
  kind: OfferKind;
  title: string;
  description: string;
  price: OfferPrice;
  priceIssue?: string;
  availabilityState: AvailabilityState;
  evidence: EvidenceReference;
  confidence: number;
  /** Last moment the page itself guarantees the price. */
  priceValidUntil?: number;
  /** Set when the data of the page gives only the lowest and the highest of several prices. */
  range?: { min: number; max: number; currency: string };
  /** Set when the data of the page holds the price only as words for people, so the visible page may answer. */
  inWords?: boolean;
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toArray(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function text(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = collapse(value);
    return trimmed || undefined;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

function firstText(value: unknown): string | undefined {
  for (const item of toArray(value)) {
    const found = text(item);
    if (found !== undefined) return found;
  }
  return undefined;
}

function mapAvailability(raw: string | undefined): AvailabilityState {
  if (!raw) return "unknown";
  const token = (raw.trim().toLowerCase().split(/[/#]/).pop() ?? "").replace(/[^a-z]/g, "");
  if (["instock", "instoreonly", "onlineonly", "limitedavailability", "available", "tersedia", "ready", "ada"].includes(token)) {
    return "in_stock";
  }
  if (["outofstock", "soldout", "discontinued", "unavailable", "habis", "kosong"].includes(token)) return "out_of_stock";
  if (["preorder", "backorder", "presale", "onrequest"].includes(token)) return "on_request";
  return "unknown";
}

function toOfferPrice(reading: PriceReading, billingUnit: BillingUnit, terms: PriceTerms = NO_TERMS): OfferPrice {
  return {
    priceType: reading.priceType,
    billingUnit,
    ...(reading.amount ? { amount: reading.amount } : {}),
    ...(reading.minAmount ? { minAmount: reading.minAmount } : {}),
    ...(reading.maxAmount ? { maxAmount: reading.maxAmount } : {}),
    tax: mergeTax(reading.tax, terms.tax),
    fees: terms.fees,
  };
}

function refused(refusal: string, tax: OfferTax = { treatment: "unknown" }): PriceReading {
  return { priceType: "quote_only", tax, refusal };
}

/** Turns a fixed price into the lowest of several. A price of nothing stays as it is. */
function asStartingPrice(reading: PriceReading): PriceReading {
  if (reading.priceType !== "fixed" || !reading.amount || reading.amount.amount === 0) return reading;
  const { amount, ...rest } = reading;
  return { ...rest, priceType: "from", minAmount: amount };
}

function noteRefusal(ctx: ExtractContext, title: string, reading: PriceReading): void {
  if (reading.refusal) ctx.notes.push(`"${title}" is quote_only because ${reading.refusal}.`);
}

function kindForTypes(types: string[]): OfferKind {
  if (types.some((type) => BOOKING_TYPES.has(type))) return "booking";
  if (types.includes("Service")) return "service";
  return "product";
}

function kindFromBillingUnit(billingUnit: BillingUnit): OfferKind {
  if (billingUnit === "per_night") return "booking";
  if (billingUnit === "once") return "product";
  return "service";
}

function nodeTypes(record: Record<string, unknown>): string[] {
  const raw = record["@type"];
  if (typeof raw === "string") return [raw];
  if (Array.isArray(raw)) return raw.filter((item): item is string => typeof item === "string");
  return [];
}

/** Visits every record in structured data, down to a depth and a number that a hostile page cannot exceed. */
export function walkJsonLd(node: unknown, visit: (record: Record<string, unknown>) => void): void {
  const state = { count: 0 };
  const step = (value: unknown, depth: number): void => {
    if (depth > MAX_JSONLD_DEPTH || state.count >= MAX_JSONLD_NODES) return;
    if (Array.isArray(value)) {
      for (const item of value) step(item, depth + 1);
      return;
    }
    if (!isRecord(value)) return;
    state.count += 1;
    visit(value);
    for (const [key, child] of Object.entries(value)) {
      if (key === "@context") continue;
      step(child, depth + 1);
    }
  };
  step(node, 0);
}

function priceSpecs(node: Record<string, unknown> | undefined): Record<string, unknown>[] {
  return toArray(node?.priceSpecification).filter(isRecord);
}

/** Billing unit of a JSON-LD price. Returns null when the unit is stated but not supported. */
function jsonLdUnit(nodes: Array<Record<string, unknown> | undefined>): BillingUnit | undefined | null {
  for (const node of nodes) {
    for (const holder of [...priceSpecs(node), ...(node ? [node] : [])]) {
      const reference = isRecord(holder.referenceQuantity) ? holder.referenceQuantity : undefined;
      if (reference?.value !== undefined && text(reference.value) !== "1") return null;
      if (holder.billingDuration !== undefined && !["1", "P1M"].includes(text(holder.billingDuration) ?? "")) return null;
      const unit = text(holder.unitText) ?? text(holder.unitCode) ?? text(reference?.unitText) ?? text(reference?.unitCode);
      if (unit) return readBillingUnit(unit) ?? null;
      if (text(holder.billingDuration) === "P1M") return "per_month";
    }
  }
  return undefined;
}

/** The lowest and highest price of offers that the data does not name one by one. */
function aggregateRange(offerNode: Record<string, unknown> | undefined): Candidate["range"] {
  if (!offerNode || !nodeTypes(offerNode).includes("AggregateOffer") || offerNode.name !== undefined) return undefined;
  const currency = text(offerNode.priceCurrency)?.toUpperCase();
  if (!currency || !isSupportedCurrency(currency)) return undefined;
  const [min, max] = [offerNode.lowPrice, offerNode.highPrice].map((value) =>
    parseMachineAmount(firstText(value) ?? "", currencyExponent(currency)),
  );
  return min !== undefined && max !== undefined && min < max ? { min, max, currency } : undefined;
}

/** "priceSpecification": { "description": "Rp 70.000/dudukan" } without any number of its own. */
function pricedInWords(offerNode: Record<string, unknown>, ctx: ExtractContext): boolean {
  const holders = [offerNode, ...priceSpecs(offerNode)];
  if (holders.some((holder) => [holder.price, holder.lowPrice, holder.minPrice, holder.maxPrice].some((value) => value !== undefined)))
    return false;
  return priceSpecs(offerNode).some((spec) => hasPrice(firstText(spec.description) ?? "", ctx.dollarCurrency));
}

function jsonLdTax(nodes: Array<Record<string, unknown> | undefined>): OfferTax {
  for (const node of nodes) {
    for (const holder of [...(node ? [node] : []), ...priceSpecs(node)]) {
      const value = text(holder.valueAddedTaxIncluded) ?? holder.valueAddedTaxIncluded;
      if (value === true || (typeof value === "string" && /(^|\/)true$/i.test(value))) return { treatment: "included" };
      if (value === false || (typeof value === "string" && /(^|\/)false$/i.test(value))) return { treatment: "excluded" };
    }
  }
  return { treatment: "unknown" };
}

function readJsonLdAmount(raw: string, currency: string, ctx: ExtractContext): PriceReading {
  if (/^\d+(\.\d+)?$/.test(raw)) {
    const amount = parseMachineAmount(raw, currencyExponent(currency));
    if (amount === undefined) return refused("the number format is not clear");
    return { priceType: "fixed", amount: { amount, currency }, tax: { treatment: "unknown" } };
  }
  return readPriceText(raw, { declaredCurrency: currency, dollarCurrency: ctx.dollarCurrency, dotIsDecimal: true });
}

function readJsonLdPrice(offerNode: Record<string, unknown>, currency: string, ctx: ExtractContext): PriceReading {
  const rawPrice = firstText(offerNode.price);
  if (rawPrice !== undefined) {
    const reading = readJsonLdAmount(rawPrice, currency, ctx);
    const current = priceSpecs(offerNode).filter((spec) => !/ListPrice|SRP|MSRP|Strikethrough|Minimum/i.test(text(spec.priceType) ?? ""));
    const disagrees = current.some((spec) => {
      const other = firstText(spec.price);
      return other !== undefined && readJsonLdAmount(other, currency, ctx).amount?.amount !== reading.amount?.amount;
    });
    return disagrees ? refused("the page states two prices") : reading;
  }
  const lowText = firstText(offerNode.lowPrice);
  const highText = firstText(offerNode.highPrice);
  if (lowText === undefined) return refused("there is no number");
  const low = readJsonLdAmount(lowText, currency, ctx);
  if (low.priceType !== "fixed" || !low.amount) return low;
  const { tax } = low;
  if (highText === undefined) return { priceType: "from", minAmount: low.amount, tax };
  const high = readJsonLdAmount(highText, currency, ctx);
  if (high.priceType !== "fixed" || !high.amount || high.amount.amount < low.amount.amount) return refused("the price range is not clear");
  if (high.amount.amount === low.amount.amount) return low;
  return { priceType: "range", minAmount: low.amount, maxAmount: high.amount, tax };
}

function jsonLdSourceKey(parent: Record<string, unknown>, offerNode: Record<string, unknown> | undefined): string | undefined {
  for (const node of [parent, offerNode]) {
    if (!node) continue;
    for (const field of ["sku", "productID", "gtin", "gtin13", "gtin14", "gtin12", "gtin8"]) {
      const value = text(node[field]);
      if (value) return value;
    }
  }
  return undefined;
}

interface JsonLdCandidateInput {
  parent: Record<string, unknown>;
  offerNode: Record<string, unknown> | undefined;
  index: number;
  parentType: string;
  kind: OfferKind;
  title: string;
  description: string;
  ctx: ExtractContext;
}

/** The words of a price specification that say when and for what it is paid. */
function specText(spec: Record<string, unknown>): string {
  const reference = isRecord(spec.referenceQuantity) ? spec.referenceQuantity : {};
  return [spec.unitText, spec.name, spec.description, reference.unitText].map((value) => firstText(value) ?? "").join(" | ");
}

/**
 * The price per month of an offer that states its period in its price specifications. Undefined when they say nothing about
 * a period, so the other rules decide.
 */
function readMonthlySpec(offerNode: Record<string, unknown>, ctx: ExtractContext): { reading: PriceReading; seat?: string } | undefined {
  const specs = priceSpecs(offerNode)
    .filter((spec) => !/ListPrice|SRP|MSRP|Strikethrough|Minimum/i.test(text(spec.priceType) ?? "") && firstText(spec.price) !== undefined)
    .map((spec) => {
      const reference = isRecord(spec.referenceQuantity) ? spec.referenceQuantity : {};
      const code = text(spec.unitCode) ?? text(reference.unitCode);
      const words = specText(spec);
      const duration = text(spec.billingDuration);
      // "$6 billed monthly" inside the terms for a year names this very price.
      const read = (value: string) => readPriceText(value, { dollarCurrency: ctx.dollarCurrency });
      const named = duration === "P1M" ? monthlyAlternative([words], read)?.reading.amount : undefined;
      const own = named && readJsonLdAmount(firstText(spec.price) ?? "", named.currency, ctx).amount;
      const saysYear = YEAR_WORDS.test(words) && !(own && own.amount === named.amount);
      const yearly = saysYear || code === "ANN" || /^P(?:1Y|12M)$/.test(duration ?? "");
      const unitText = (text(spec.unitText) ?? "").replace(SEAT_RATE, " ");
      const single = reference.value === undefined || text(reference.value) === "1";
      const monthly =
        !yearly && single && (duration === undefined ? code === "MON" || readBillingUnit(unitText) === "per_month" : duration === "P1M");
      return { spec, words, yearly, monthly };
    });
  if (specs.length === 0 || !specs.every(({ yearly, monthly }) => yearly || monthly)) return undefined;
  const [month, ...others] = specs.filter(({ monthly }) => monthly);
  if (!month) return { reading: refused(PAID_BY_YEAR) };
  if (others.length > 0) return { reading: refused("the page states two prices") };
  const currency = text(month.spec.priceCurrency ?? offerNode.priceCurrency)?.toUpperCase();
  if (!currency || !isSupportedCurrency(currency)) return { reading: refused("the currency is not clear") };
  const amountOf = (value: unknown) => readJsonLdAmount(firstText(value) ?? "", currency, ctx);
  const reading = amountOf(month.spec.price);
  if (offerNode.price !== undefined) {
    const own = amountOf(offerNode.price).amount?.amount;
    if (!specs.some(({ spec }) => amountOf(spec.price).amount?.amount === own)) return { reading: refused("the page states two prices") };
  }
  const reference = isRecord(month.spec.referenceQuantity) ? month.spec.referenceQuantity : {};
  const seat = seatOf(month.words) ?? new RegExp(`^${SEAT_WORD}$`, "i").exec(text(reference.unitText) ?? "")?.[1]?.toLowerCase();
  if (!seat && specs.length > 1 && ctx.$("main, body").first().text().match(SEAT_ON_PAGE)) {
    return { reading: refused("the page sells by seat, and this price does not say so") };
  }
  return { reading: reading.priceType === "fixed" ? { ...reading, billingUnit: "per_month" } : reading, ...(seat ? { seat } : {}) };
}

function seatOf(value: string): string | undefined {
  const match = SEAT_RATE.exec(value);
  return (match?.[1] ?? match?.[2])?.toLowerCase();
}

const withSeat = (title: string, seat: string | undefined): string => (seat ? `${title} · per ${seat}` : title);

/**
 * How often a JSON-LD price is paid, when the JSON-LD itself does not say. The visible page may answer.
 * A price that probably repeats is refused, because "$19" and "$19 per month" are different promises.
 */
function readMissingPeriod(input: JsonLdCandidateInput, reading: PriceReading): PriceReading {
  const { parent, offerNode, title, ctx } = input;
  if (reading.priceType === "quote_only" || reading.billingUnit) return reading;
  const ownText = [offerNode?.name, offerNode?.description, offerNode?.category].map((value) => firstText(value) ?? "").join(" ");
  if (ONE_TIME_WORDS.test(ownText) && PERIOD_WORDS.test(ownText)) {
    return refused("the page describes both recurring and one-time charges", reading.tax);
  }
  const shown = readPriceUnderHeading(title, reading, ctx);
  if (shown?.billingUnit) return { ...reading, billingUnit: shown.billingUnit };
  if (shown?.refusal) return refused(shown.refusal, reading.tax);
  if (shown?.oneTime || ONE_TIME_WORDS.test(ownText)) return reading;
  if (reading.amount?.amount === 0) return reading;
  const described = [ownText, ...[parent.name, parent.category, parent.description].map((value) => firstText(value) ?? "")].join(" ");
  const software = nodeTypes(parent).some((type) => SOFTWARE_TYPES.has(type)) || REPEATING.test(described);
  const volumePricing = toArray(offerNode?.offers)
    .filter(isRecord)
    .some((tier) => tier.eligibleQuantity || tier.priceSpecification);
  const amounts = [reading.amount, reading.minAmount, reading.maxAmount].filter((amount) => amount !== undefined);
  const monthly = amounts.filter((amount) => isShownPerMonth(amount, ctx));
  const perMonth = monthly.length > 0;
  // One equal amount may belong to something else on the page. Both ends of a range do not.
  if (reading.priceType === "range" && monthly.length === 2)
    return paidByYear([], ctx) ? refused(PAID_BY_YEAR, reading.tax) : { ...reading, billingUnit: "per_month" };
  return software || volumePricing || perMonth || PERIOD_WORDS.test(ownText) ? refused(PERIOD_NOT_CLEAR, reading.tax) : reading;
}

function buildJsonLdCandidate(input: JsonLdCandidateInput): Candidate {
  const { parent, offerNode, index, parentType, description, ctx } = input;
  const currencyRaw = text(offerNode?.priceCurrency ?? parent.priceCurrency)?.toUpperCase();
  const monthly = offerNode ? readMonthlySpec(offerNode, ctx) : undefined;
  const title = withSeat(input.title, monthly?.seat);
  const unit = monthly ? undefined : jsonLdUnit([offerNode, parent]);
  const validUntilText = text(offerNode?.priceValidUntil);
  const validUntilMs = validUntilText ? Date.parse(validUntilText) : Number.NaN;
  // A date without a time covers that whole day.
  const priceValidUntil = Number.isFinite(validUntilMs)
    ? validUntilMs + (/^\d{4}-\d{2}-\d{2}$/.test(validUntilText ?? "") ? 86_400_000 - 1000 : 0)
    : undefined;

  let reading: PriceReading;
  if (!offerNode) reading = refused("there is no price");
  else if (monthly && !(priceValidUntil !== undefined && priceValidUntil <= Date.parse(ctx.observedAt))) reading = monthly.reading;
  else if (!currencyRaw || !isSupportedCurrency(currencyRaw)) reading = refused("the currency is not clear");
  else if (unit === null) reading = refused("the billing unit is not supported");
  else if (priceValidUntil !== undefined && priceValidUntil <= Date.parse(ctx.observedAt))
    reading = refused("the page says the price has expired");
  else reading = readJsonLdPrice(offerNode, currencyRaw, ctx);
  if (reading.billingUnit && unit && reading.billingUnit !== unit) reading = refused("the page states two billing units");
  if (!unit && !monthly) reading = readMissingPeriod(input, reading);
  if (startsAtQuantity(firstText(offerNode?.description) ?? "")) reading = asStartingPrice(reading);
  noteRefusal(ctx, title, reading);
  const kind = input.kind === "product" && reading.billingUnit ? kindFromBillingUnit(reading.billingUnit) : input.kind;
  const price = toOfferPrice(reading, reading.billingUnit ?? unit ?? "once", { tax: jsonLdTax([offerNode, parent]), fees: [] });
  const priced = price.priceType !== "quote_only";

  const availabilityState = mapAvailability(text(offerNode?.availability) ?? text(parent.availability));
  const confidence = priced ? (availabilityState === "unknown" ? 0.8 : 0.9) : 0.3;
  const sourceKey = jsonLdSourceKey(parent, offerNode) ?? input.title;
  const range = aggregateRange(offerNode);
  const locator = offerNode ? `jsonld:${parentType}/offers[${index}]` : `jsonld:${parentType}`;
  return {
    adapter: "schema_org",
    sourceKey,
    kind,
    title,
    description,
    price,
    priceIssue: reading.refusal,
    availabilityState,
    ...(priced && priceValidUntil !== undefined ? { priceValidUntil } : {}),
    ...(range ? { range } : {}),
    ...(offerNode && !priced && pricedInWords(offerNode, ctx) ? { inWords: true } : {}),
    evidence: {
      type: "page",
      url: ctx.url,
      locator,
      note: `Extracted from JSON-LD ${parentType}.`,
      observedAt: ctx.observedAt,
    },
    confidence,
  };
}

function jsonLdCandidatesFromParent(parent: Record<string, unknown>, ctx: ExtractContext): Candidate[] {
  const types = nodeTypes(parent);
  const parentType = types[0] ?? "Thing";
  const kind = kindForTypes(types);
  const parentTitle = text(parent.name ?? parent.headline);
  if (!parentTitle) {
    ctx.notes.push("Skipped a JSON-LD item without a name.");
    return [];
  }
  const parentDescription = text(parent.description) ?? parentTitle;
  const offerNodes = toArray(parent.offers ?? parent.makesOffer).filter(isRecord);
  if (offerNodes.length === 0) {
    return [
      buildJsonLdCandidate({
        parent,
        offerNode: undefined,
        index: 0,
        parentType,
        kind,
        title: parentTitle,
        description: parentDescription,
        ctx,
      }),
    ];
  }
  return offerNodes.map((offerNode, index) => {
    const offerName = text(offerNode.name ?? offerNode.headline);
    return buildJsonLdCandidate({
      parent,
      offerNode,
      index,
      parentType,
      kind,
      title: offerName ?? parentTitle,
      description: parentDescription,
      ctx,
    });
  });
}

const FROM_HEADER = /\b(from|starting|mulai|minimum|min)\b/i;

/** Billing unit named by a column header. Returns null for a unit or period that is not supported. */
function columnUnit(header: string): BillingUnit | undefined | null {
  if (UNSUPPORTED_PERIOD.test(header)) return null;
  const rest = header.replace(/[()]/g, " ").replace(new RegExp(PRICE_HEADER.source, "gi"), " ");
  const phrase = /(?:\/|\bper\b)\s*\w+|\b(?:monthly|nightly|hourly|bulanan)\b/i.exec(rest)?.[0];
  return phrase ? (readBillingUnit(phrase) ?? null) : undefined;
}

type Page = ReturnType<typeof cheerio.load>;
type PageElement = Parameters<Page>[0];

/**
 * Visible text pieces in document order, without struck-out prices. Pieces stay apart so that
 * "$9<sup>99</sup>" is never read as $999.
 */
function textPieces($: Page, element: PageElement): string[] {
  const pieces: string[] = [];
  const walk = (node: PageElement): void => {
    $(node)
      .contents()
      .each((_index, child) => {
        if (child.type === "text") {
          const value = collapse($(child).text());
          if (value) pieces.push(value);
        } else if (child.type === "tag" && !/^(del|s|strike|script|style|template|noscript)$/.test(child.name)) {
          walk(child);
        }
      });
  };
  walk(element);
  return pieces;
}

function bodyPieces(ctx: ExtractContext): string[] {
  ctx.body ??= textPieces(ctx.$, ctx.$("body").toArray()[0] as PageElement);
  return ctx.body;
}

const amountKey = ({ amount, currency }: Money): string => `${currency} ${amount}`;

/** True when the page shows this amount per month somewhere, also for something with another name. */
const isShownPerMonth = (amount: Money, ctx: ExtractContext): boolean => shownPerMonth(amount, ctx) !== undefined;

function shownPerMonth(amount: Money, ctx: ExtractContext): ShownMonthly | undefined {
  if (!ctx.monthlyAmounts) {
    const pieces = bodyPieces(ctx);
    ctx.monthlyAmounts = new Map();
    for (const [index, piece] of pieces.entries()) {
      if (!/\d/.test(piece)) continue;
      const start = hasPrice(piece, ctx.dollarCurrency) ? index : index - 1;
      if (start < 0 || !hasPrice(pieces.slice(start, index + 1).join(" "), ctx.dollarCurrency)) continue;
      const joined = joinPricePieces(pieces, index, start, new Set()).replace(/[*†‡\s]+$/, "");
      const plain = joined
        .replace(SEAT_RATE, " ")
        .replace(YEAR_BILLING, " ")
        .replace(/[\s/]+$/, "");
      const reading = readPriceText(plain, { dollarCurrency: ctx.dollarCurrency });
      if (!reading.amount || reading.billingUnit !== "per_month") continue;
      // How it is billed stands behind the price, before the next one.
      const behind = pieces.slice(index + 1, index + 5);
      const next = behind.findIndex((other) => hasPrice(other, ctx.dollarCurrency));
      const until = next < 0 ? behind : [...behind.slice(0, next), (behind[next] ?? "").split(/[^\p{L}\s]/u)[0] ?? ""];
      const byYear = YEAR_BILLING.test([joined, ...until].join(" "));
      const key = amountKey(reading.amount);
      const shown = ctx.monthlyAmounts.get(key) ?? { byYear: false, seats: new Set() };
      ctx.monthlyAmounts.set(key, { byYear: shown.byYear || byYear, seats: shown.seats.add(seatOf(joined)) });
    }
  }
  return ctx.monthlyAmounts.get(amountKey(amount));
}

function hasPrice(value: string, dollarCurrency: string | null): boolean {
  // "PHP 8" in a feature list is a programming language, not pesos.
  if (/\bPHP\b/i.test(value) && !/₱/.test(value)) return false;
  return /\d/.test(value) && (detectCurrency(value, dollarCurrency ?? "USD") !== undefined || /[$£¥]/.test(value));
}

/** True when another price column answers the same question as the chosen one, so neither is "the" price. */
function sharesUnit(cell: string, chosen: string, header: string[], cells: string[], priceCol: number, ctx: ExtractContext): boolean {
  if (cell === chosen) return false;
  const unitAt = (index: number) =>
    columnUnit(header[index] ?? "") ?? readPriceText(cells[index] ?? "", { dollarCurrency: ctx.dollarCurrency }).billingUnit;
  const index = cells.findIndex((value, position) => position !== priceCol && value === cell);
  if (UNSUPPORTED_PERIOD.test(`${header[index] ?? ""} ${cell}`)) return false;
  return unitAt(index) === unitAt(priceCol);
}

const QUANTITY_HEADER =
  /^(?:subscribers?|contacts?|emails?|messages?|pelanggan|kontak|pesan)(?:\s*\/\s*(?:mo(?:nth)?|bulan))?(?:\s+(?:sends|included))?$/i;
const QUANTITY_VALUE = /^\d[\d.,\s]*$/;
const OVERAGE_HEADER = /\b(?:overages?|extra usage|additional usage)\b/i;

/** A caption or a heading tied to a single table can name the plan or the product family. */
function priceTableHeading($: Page, table: PageElement): string {
  const heading = "h1, h2, h3, h4, h5, h6";
  const near = $(table).children("caption").first().text() || $(table).prevAll(heading).first().text();
  if (near) return collapse(near);
  const owner = $(table)
    .parents()
    .slice(0, 3)
    .toArray()
    .find((element) => $(element).find("table").length === 1 && $(element).find(heading).length > 0);
  return owner ? collapse($(owner).find(heading).first().text()) : "";
}

function tableCandidates($: Page, ctx: ExtractContext): Candidate[] {
  const candidates: Candidate[] = [];
  const tables = $("table").toArray();
  tables.forEach((tableEl, tableIdx) => {
    const tableNumber = tableIdx + 1;
    const rowEls = $(tableEl)
      .find("tr")
      .toArray()
      .filter((tr) => $(tr).parents("table").toArray()[0] === tableEl);
    if (rowEls.length === 0) return;
    const firstHeader = rowEls.find((row) => $(row).children("th").length > 0 && $(row).children("td").length === 0);
    if (firstHeader) {
      const headerCtx: ExtractContext = { ...ctx, notes: [] };
      const headerOffers = blockCandidates($, headerCtx, $(firstHeader).children("th").toArray(), { tableNumber });
      if (headerOffers.filter(({ price }) => price.priceType !== "quote_only").length >= 2) {
        candidates.push(...headerOffers);
        ctx.notes.push(...headerCtx.notes);
        return;
      }
    }
    const rows = rowEls.map((tr) => ({
      cells: $(tr)
        .children("th, td")
        .toArray()
        .map((cell) => textPieces($, cell).join(" ")),
      header: $(tr).children("th").length > 0 && $(tr).children("td").length === 0,
    }));
    const headerIndex = rows.findIndex((row) => row.header);
    const header = headerIndex >= 0 ? rows[headerIndex]?.cells : undefined;
    const bodyRows = rows.filter((_row, index) => index !== headerIndex).filter((row) => row.cells.length > 0);
    if (bodyRows.length === 0) return;
    const columnCount = Math.max(...rows.map((row) => row.cells.length));

    const isPriceHeader = (cell: string) => PRICE_HEADER.test(cell) && !OLD_PRICE_HEADER.test(cell) && !OVERAGE_HEADER.test(cell);
    let priceCol = header ? header.findIndex(isPriceHeader) : -1;
    const guessed = priceCol < 0;
    if (priceCol < 0) {
      let best = -1;
      let bestCount = 0;
      for (let col = 0; col < columnCount; col += 1) {
        let count = 0;
        for (const row of bodyRows) {
          const value = row.cells[col] ?? "";
          if (
            header &&
            (OLD_PRICE_HEADER.test(header[col] ?? "") || EARNED_HEADER.test(header[col] ?? "") || OVERAGE_HEADER.test(header[col] ?? ""))
          )
            continue;
          if (hasPrice(value, ctx.dollarCurrency)) count += 1;
        }
        if (count > bestCount) {
          best = col;
          bestCount = count;
        }
      }
      if (best >= 0 && bestCount * 2 >= bodyRows.length) priceCol = best;
    }
    if (priceCol < 0) {
      ctx.notes.push("Skipped a table without a price column.");
      return;
    }

    let titleCol = -1;
    if (header) {
      titleCol = header.findIndex((cell, index) => index !== priceCol && TITLE_HEADER.test(cell));
      if (titleCol < 0) titleCol = header.findIndex((_cell, index) => index !== priceCol);
    } else {
      titleCol = priceCol === 0 ? 1 : 0;
    }
    if (titleCol < 0 || titleCol === priceCol) return;
    if (header?.some((cell, index) => index !== priceCol && RECORD_HEADER.test(cell))) {
      ctx.notes.push("Skipped a list of records.");
      return;
    }
    if (FEE_TABLE.test(priceTableHeading($, tableEl))) {
      ctx.notes.push("Skipped a table with fees for payments.");
      return;
    }
    if (bodyRows.some(({ cells }) => EARNED_ROW.test(cells[titleCol] ?? ""))) {
      ctx.notes.push("Skipped a table about what somebody earns.");
      return;
    }
    const quantityCol = header?.findIndex((cell, index) => index !== priceCol && QUANTITY_HEADER.test(cell)) ?? -1;
    const tableHeading = quantityCol >= 0 ? priceTableHeading($, tableEl) : "";
    const planFromHeading = /^(.+?)\s+(?:pricing tiers?|price tiers?|tiers?)$/i.exec(tableHeading)?.[1];
    const availabilityCol = header ? header.findIndex((cell) => AVAILABILITY_HEADER.test(cell)) : -1;
    const unitCol = header
      ? header.findIndex(
          (cell, index) => index !== priceCol && !PRICE_HEADER.test(cell) && !OVERAGE_HEADER.test(cell) && UNIT_HEADER.test(cell),
        )
      : -1;
    const priceHeader = header?.[priceCol] ?? "";
    const headerCurrency = detectCurrency(priceHeader, ctx.dollarCurrency ?? undefined);
    const headerTerms = readLocalTerms([priceHeader, (/\(([^)]*)\)/.exec(priceHeader)?.[1] ?? "").trim()]);
    const headerUnit = columnUnit(priceHeader);

    bodyRows.forEach((row) => {
      const trNumber = rows.indexOf(row) + 1;
      const cell = $(rowEls[trNumber - 1] as PageElement)
        .children("th, td")
        .toArray()[priceCol];
      const own = !header && cell ? textPieces($, cell) : [];
      const [name = "", ...ownPrice] = own;
      if (
        cell?.type === "tag" &&
        cell.name === "th" &&
        ownPrice.length > 0 &&
        !/\d/.test(name) &&
        hasPrice(ownPrice.join(" "), ctx.dollarCurrency)
      ) {
        candidates.push(...blockCandidates($, ctx, [cell], { names: new Map([[cell, name]]), tableNumber }));
        return;
      }
      const cellTitle = collapse(row.cells[titleCol] ?? "");
      const quantity = quantityCol >= 0 ? collapse(row.cells[quantityCol] ?? "") : "";
      const namedPlan = titleCol === quantityCol ? planFromHeading : cellTitle;
      if (quantityCol >= 0 && (!namedPlan || !QUANTITY_VALUE.test(quantity))) return;
      const family = titleCol === quantityCol ? undefined : tableHeading;
      const volume = quantityCol >= 0 ? `${quantity} ${header?.[quantityCol]?.toLowerCase()}` : undefined;
      const title = [...new Set([family, namedPlan, volume].filter(Boolean))].join(" · ");
      if (!title) return;
      const priceText = collapse(row.cells[priceCol] ?? "");
      const availabilityState = availabilityCol >= 0 ? mapAvailability(row.cells[availabilityCol]) : "unknown";
      const cellCurrency = detectCurrency(priceText, ctx.dollarCurrency ?? undefined);
      let reading = readPriceText(priceText, {
        dollarCurrency: ctx.dollarCurrency,
        ...(headerCurrency && !/[$£¥]/.test(priceText) && !cellCurrency ? { declaredCurrency: headerCurrency } : {}),
      });
      const cellUnit = unitCol >= 0 ? readBillingUnit(row.cells[unitCol] ?? "") : undefined;
      const units = new Set([reading.billingUnit, headerUnit, cellUnit].filter((unit) => unit !== undefined));
      const otherPrices = row.cells.filter(
        (cell, index) => index !== priceCol && header && isPriceHeader(header[index] ?? "") && hasPrice(cell, ctx.dollarCurrency),
      );
      // Without a column that is called a price, each column can be a plan with a price of its own.
      const eachColumn =
        guessed &&
        row.cells.some((cell, index) => {
          const name = header?.[index] ?? "";
          const other = [OLD_PRICE_HEADER, EARNED_HEADER, OVERAGE_HEADER].some((pattern) => pattern.test(name));
          return header && index !== priceCol && index !== titleCol && !other && hasPrice(cell, ctx.dollarCurrency);
        });
      if (reading.priceType !== "quote_only") {
        if (SCALED_HEADER.test(priceHeader)) reading = refused("the column header changes the scale of its numbers", reading.tax);
        else if (row.cells.some((cell, index) => index !== priceCol && PER_AMOUNT.test(cell)))
          reading = refused("the price is for another quantity or period", reading.tax);
        else if (units.has(null) || units.size > 1) reading = refused("the billing unit is not supported", reading.tax);
        else if (FROM_HEADER.test(priceHeader)) reading = refused("the column shows a starting price", reading.tax);
        else if (eachColumn || otherPrices.some((cell) => sharesUnit(cell, priceText, header ?? [], row.cells, priceCol, ctx))) {
          reading = refused("the row has more than one price", reading.tax);
        }
      }
      noteRefusal(ctx, title, reading);
      const [namedUnit] = units;
      const billingUnit = namedUnit ?? "once";
      const localTerms = readLocalTerms(row.cells.filter((_cell, index) => index !== priceCol && index !== titleCol));
      const price = toOfferPrice(reading, billingUnit, mergeTerms(headerTerms, localTerms));
      const priced = price.priceType !== "quote_only";
      const extras = row.cells.flatMap((cell, index) => {
        if (index === titleCol || index === priceCol || !cell) return [];
        const column = header?.[index] ?? "";
        return [OVERAGE_HEADER.test(column) ? `${column}: ${cell}` : cell];
      });
      candidates.push({
        adapter: "page_table",
        sourceKey: title,
        kind: kindFromBillingUnit(billingUnit),
        title,
        description: extras.length > 0 ? extras.join(", ") : title,
        price,
        priceIssue: reading.refusal,
        availabilityState,
        evidence: {
          type: "page",
          url: ctx.url,
          locator: `table:nth-of-type(${tableNumber}) tr:nth-child(${trNumber})`,
          note: "Extracted from a pricing table row.",
          observedAt: ctx.observedAt,
        },
        confidence: priced ? (price.priceType === "fixed" ? 0.7 : 0.6) : 0.3,
      });
    });
  });
  return candidates;
}

const CUSTOM_PRICING_PATTERN = /\b(talk to us|contact us|hubungi kami)\b.*\b(pricing|price|harga)\b|\bcustom pricing\b|\bcustom quote\b/i;
const SAVING_TEXT = /\b(save|saving|savings|hemat|diskon|discount|cashback)\b/i;
const EXTRA_USAGE_RATE = /^(?:extra|additional|overage)\b.+?(?:\/|\bper\b)\s*\d[\d,.]*(?:\s|$)/i;
const MEASURED_RATE = /(?:\/|\bper\b)\s*\d[\d,.]*\s+(?:e-?mails?|messages?|contacts?|subscribers?|validations?|requests?)\b/i;
const TRIAL_SEQUENCE = /\b(?:free|trial)\b.{0,64}\bthen\b/i;
const MAX_JOINED_PIECES = 4;

/** Joins a price with the neighbouring pieces that change its meaning, such as "From", ".000", or "/ month". */
function joinPricePieces(pieces: readonly string[], index: number, start: number, titles: ReadonlySet<string>): string {
  let joined = pieces.slice(start, index + 1).join(" ");
  const previous = pieces[start - 1] ?? "";
  // "Mulai" is both "from" and the name of a plan ("Start"), so a known title is never joined.
  if (
    !titles.has(previous.toLowerCase()) &&
    (TRIAL_SEQUENCE.test(previous) ||
      /(^|\s)(from|starting at|starting from|starts at|mulai|mulai dari|dari|up to|hingga|save|hemat|was|normal|only|hanya)\s*:?$/i.test(
        previous,
      ))
  ) {
    joined = `${previous} ${joined}`;
  }
  for (let next = index + 1; next <= index + MAX_JOINED_PIECES && next < pieces.length; next += 1) {
    const piece = pieces[next] ?? "";
    const continues =
      /[/+]$|\b(per|a)$/i.test(joined) ||
      /^(\d{1,2}|[.,]\d+)$/.test(piece) ||
      /^([/+*%~–-]|(per|a|an|each|rb|ribu|jt|juta|k|m|million|thousand|excl|incl|plus|belum termasuk|sudah termasuk|termasuk|or|atau)\b)/i.test(
        piece,
      ) ||
      /^\((excl|incl|belum|sudah|termasuk|\+)/i.test(piece) ||
      isUnitText(piece);
    if (!continues) break;
    joined = `${joined} ${piece}`;
    // A footnote mark closes a price. What follows is about something else.
    if (hasFootnoteMark(piece)) break;
  }
  return joined;
}

/** True for a piece that only names a billing period, such as "monthly", "/ month", or "Billed yearly". */
function isUnitText(piece: string): boolean {
  if (UNSUPPORTED_PERIOD.test(piece)) return /^(?:\/\s*)?(?:(?:billed|paid|per|a|ditagih|dibayar)\s+)*[a-z]+$/i.test(piece);
  return Boolean(readBillingUnit(piece));
}

/** The pieces with a price, each with the words around it that change its meaning. */
function pricedPieces(pieces: readonly string[], titles: ReadonlySet<string>, ctx: ExtractContext) {
  return pieces
    .map((piece, index) => ({ piece, index }))
    .filter(({ piece, index }) => {
      if (isAllowance(piece)) return false;
      if (hasPrice(piece, ctx.dollarCurrency)) return true;
      // The currency and the number are sometimes separate elements: <sup>$</sup>49.
      return (
        /^\d/.test(piece) && hasPrice(`${pieces[index - 1] ?? ""} ${piece}`, ctx.dollarCurrency) && !/\d/.test(pieces[index - 1] ?? "")
      );
    })
    .map(({ piece, index }) => {
      const start = hasPrice(piece, ctx.dollarCurrency) ? index : index - 1;
      return { piece, index, text: joinPricePieces(pieces, index, start, titles) };
    });
}

/** Finds the one price of a card. Prices that disagree, or that cannot be read, refuse the card. */
function readCardPrice(
  pieces: readonly string[],
  titles: ReadonlySet<string>,
  attrPrice: string,
  ctx: ExtractContext,
): { reading: PriceReading; used: string[]; seat?: string } {
  const read = (value: string) => readPriceText(value, { dollarCurrency: ctx.dollarCurrency });
  const terms = withoutLongerTerms(pieces, read);
  if (terms === null) return { reading: refused(PAID_BY_YEAR), used: [] };
  if (terms) {
    const month = readCardPrice(terms.pieces, titles, "", { ...ctx, body: [] });
    const { amount, billingUnit } = month.reading;
    if (month.reading.refusal || (amount && billingUnit === "per_month" && amount.amount > terms.above)) return month;
    return { reading: refused(PAID_BY_YEAR), used: month.used };
  }
  const found = pricedPieces(pieces, titles, ctx);
  const monthly = monthlyAlternative(pieces, read);
  if (monthly) {
    const others = found.filter(({ piece }) => piece !== monthly.piece).map(({ text: value }) => read(value).amount?.amount);
    const highest = others.every((value) => value !== undefined && value <= (monthly.reading.amount?.amount ?? 0));
    const seat = seatOf(monthly.piece);
    if (highest) return { reading: monthly.reading, used: found.map(({ piece }) => piece), ...(seat ? { seat } : {}) };
  }
  const withoutSeat = (value: string) => read(value.replace(SEAT_RATE, " "));
  const former = formerPrice(pieces, found, withoutSeat);
  const priced = found.filter((item) => item !== former);
  if (priced.length === 0) {
    if (!/\d/.test(attrPrice)) return { reading: refused("there is no price"), used: [] };
    return { reading: readPriceText(attrPrice, { dollarCurrency: ctx.dollarCurrency }), used: [attrPrice] };
  }

  const used = priced.map(({ piece }) => piece);
  if (pieces.some(endsAfterStart)) return { reading: refused("the price is only for the first period"), used };
  const readings: PriceReading[] = [];
  const seats = new Set<string>();
  let refusal: PriceReading | undefined;
  for (const { text: shownText } of priced) {
    const footnotes = footnotesOf(shownText, bodyPieces(ctx));
    if (footnotes) {
      const refusal = footnoteRefusal(footnotes.notes);
      if (refusal) return { reading: refused(refusal), used };
    }
    const priceText = footnotes?.text ?? shownText;
    let reading = readPriceText(priceText, { dollarCurrency: ctx.dollarCurrency });
    const seat = reading.priceType === "quote_only" ? seatOf(priceText) : undefined;
    if (seat) {
      const alone = readPriceText(priceText.replace(SEAT_RATE, " "), { dollarCurrency: ctx.dollarCurrency });
      if (alone.priceType === "fixed" && alone.billingUnit === "per_month") {
        reading = alone;
        seats.add(seat);
      }
    }
    if (mayBePaidByYear(reading, pieces, ctx)) return { reading: refused(PAID_BY_YEAR, reading.tax), used };
    if (reading.priceType !== "quote_only") {
      const key = JSON.stringify(toOfferPrice(reading, reading.billingUnit ?? "once"));
      if (!readings.some((item) => JSON.stringify(toOfferPrice(item, item.billingUnit ?? "once")) === key)) readings.push(reading);
      continue;
    }
    // A saving and a rate for another quantity ("Rp9.9 per email") are not the price of the card.
    const otherRate =
      /(?:\/|\bper\b)\s*(?!(?:mo|month|bulan|bln)\b)[a-z]/i.test(priceText) ||
      EXTRA_USAGE_RATE.test(priceText) ||
      MEASURED_RATE.test(priceText);
    if (TRIAL_SEQUENCE.test(priceText)) refusal = refused("the price changes after a trial", reading.tax);
    else if (!SAVING_TEXT.test(priceText) && !otherRate) refusal = reading;
    else refusal ??= readings.length === 0 && priced.length === 1 ? reading : undefined;
  }
  if (refusal) return { reading: refusal, used };
  const [first, ...others] = readings;
  if (!first) return { reading: refused("the price is for another quantity or period"), used };
  if (others.length > 0 || seats.size > 1) return { reading: refused("the card shows more than one price"), used };
  const [seat] = seats;

  if (!first.billingUnit) {
    for (const piece of pieces) {
      if (!isUnitText(piece)) continue;
      const unit = readBillingUnit(piece);
      if (!unit || (first.billingUnit && first.billingUnit !== unit))
        return { reading: refused("the billing unit is not supported"), used };
      first.billingUnit = unit;
    }
    if (!first.billingUnit && pieces.some((piece) => /\b(subscription|langganan|berlangganan|renews?|billed)\b/i.test(piece))) {
      return { reading: refused(PERIOD_NOT_CLEAR), used };
    }
    // The period can stand apart from the number, so it is known only now.
    if (mayBePaidByYear(first, pieces, ctx)) return { reading: refused(PAID_BY_YEAR, first.tax), used };
  }
  return { reading: first, used, ...(seat ? { seat } : {}) };
}

/** A footnote may change what the price means. Only one about tax does not, and the tax is read with the page. */
function footnoteRefusal(notes: readonly string[]): string | undefined {
  if (notes.length === 0) return "the price has a footnote that is not on the page";
  if (notes.some((note) => YEAR_WORDS.test(note))) return PAID_BY_YEAR;
  const onlyTax = notes.every((note) => note.length <= 80 && readLocalTerms([note]).tax.treatment !== "unknown");
  return onlyTax ? undefined : "a footnote sets a condition for the price";
}

/** A price of nothing stays nothing, however it is paid. */
function mayBePaidByYear(reading: PriceReading, pieces: readonly string[], ctx: ExtractContext): boolean {
  if (reading.priceType === "quote_only" || reading.billingUnit !== "per_month" || reading.amount?.amount === 0) return false;
  return paidByYear(pieces, ctx);
}

/** "Pertahun, Hemat 35%, Perbulan" lets the visitor choose. Behind a number the same words are the unit of a price. */
function hasPerPeriodSwitch(pieces: readonly string[]): boolean {
  return pieces.some((piece, index) => {
    const other = PER_MONTH_LABEL.test(piece) ? PER_YEAR_LABEL : PER_YEAR_LABEL.test(piece) ? PER_MONTH_LABEL : undefined;
    if (!other || /\d$/.test(pieces[index - 1] ?? "")) return false;
    const [next = "", afterNext = ""] = pieces.slice(index + 1, index + 3);
    return other.test(next) || (SAVING_TEXT.test(next) && other.test(afterNext));
  });
}

/** True when the card, or a switch on the page, can mean that the price is for who pays a year in advance. */
function paidByYear(pieces: readonly string[], ctx: ExtractContext): boolean {
  if (pieces.some((piece) => YEAR_BILLING.test(piece) || YEAR_LABEL.test(piece))) return true;
  if (bodyPieces(ctx).some((piece) => ALL_BY_YEAR.test(piece))) return true;
  if (hasPerPeriodSwitch(bodyPieces(ctx))) return true;
  const labels = bodyPieces(ctx).filter((piece) => piece.length <= 24);
  return (
    labels.some((label) => PAY_YEAR_SWITCH.test(label)) ||
    (labels.some((label) => MONTH_SWITCH.test(label)) && labels.some((label) => YEAR_SWITCH.test(label)))
  );
}

const MAX_HEADING_ANCESTORS = 4;

/** Reads the visible price next to the heading of an offer. Only a price equal to the declared one counts. */
function readPriceUnderHeading(
  title: string,
  declared: PriceReading,
  ctx: ExtractContext,
): { billingUnit?: BillingUnit; refusal?: string; oneTime?: boolean } | undefined {
  const { $ } = ctx;
  if (!declared.amount) return undefined;
  const wanted = title.toLowerCase();
  const units = new Set<BillingUnit>();
  let refusal: string | undefined;
  let oneTime = false;
  const named = $("h1, h2, h3, h4, h5, h6")
    .toArray()
    .map((element) => ({ element, name: collapse($(element).text()).toLowerCase() }));
  const exact = named.filter(({ name }) => name === wanted);
  // "Hosting Entry" in the data is often "Entry" on the page. Then only the same price counts, and never a refusal.
  const partial = exact.length === 0;
  const headings = partial ? named.filter(({ name }) => name && ` ${wanted} `.includes(` ${name} `)) : exact;
  for (const { element: heading } of headings) {
    const box = $(heading)
      .parents()
      .toArray()
      .slice(0, MAX_HEADING_ANCESTORS)
      .find((element) => textPieces($, element).some((piece) => hasPrice(piece, ctx.dollarCurrency)));
    if (!box) continue;
    const pieces = textPieces($, box);
    const { reading } = readCardPrice(pieces, new Set([wanted]), "", ctx);
    if (partial && reading.amount?.amount !== declared.amount.amount) continue;
    const otherPeriod = pieces.some(
      (piece) => UNSUPPORTED_PERIOD.test(piece) && (isUnitText(piece) || hasPrice(piece, ctx.dollarCurrency)),
    );
    if (reading.refusal && pieces.some((piece) => YEAR_BILLING.test(piece) || YEAR_LABEL.test(piece))) refusal = PAID_BY_YEAR;
    else if (reading.refusal && otherPeriod) refusal = "the billing unit is not supported";
    else if (reading.refusal === PERIOD_NOT_CLEAR) refusal = reading.refusal;
    if (reading.amount?.amount !== declared.amount.amount || reading.amount.currency !== declared.amount.currency) continue;
    if (reading.billingUnit) units.add(reading.billingUnit);
    else if (pieces.some((piece) => ONE_TIME_WORDS.test(piece))) oneTime = true;
  }
  if (units.size > 1) return { refusal: "the page states two billing units" };
  const [billingUnit] = units;
  if (billingUnit) return { billingUnit };
  if (refusal) return { refusal };
  return { oneTime };
}

const CARD_SELECTOR = '[data-package], [data-plan], [data-price], [class*="pricing-card"], [class*="__plan-card"]';

/** Price cards on the page. A wrapper that holds several priced cards is not a card itself. */
function cardElements($: Page, ctx: ExtractContext) {
  const elements = $(CARD_SELECTOR).toArray();
  const priced = new Set(elements.filter((element) => textPieces($, element).some((piece) => hasPrice(piece, ctx.dollarCurrency))));
  const leaves = new Set(
    [...priced].filter(
      (element) =>
        !$(element)
          .find(CARD_SELECTOR)
          .toArray()
          .some((child) => priced.has(child)),
    ),
  );
  return elements.filter((element) => {
    const nestedCards = $(element)
      .find(CARD_SELECTOR)
      .toArray()
      .filter((child) => leaves.has(child));
    return nestedCards.length < 2;
  });
}

const NOT_FOR_SALE = "nav, header, footer, aside, dialog, table, [hidden], [aria-hidden='true']";
const CARD_ACTION_LABEL =
  /^(?:buy now|sign up|log in|get started|start (?:free|your) trial|most popular|recommended|best value|contact limit exceeded|learn more|features|save \d+%|(?:paling |ter)?populer|terlaris|rekomendasi|direkomendasikan|beli sekarang|pilih paket|coba gratis|hubungi kami)[!.\s]*$/i;
/** A price stands on its own. A sentence that mentions money is longer. */
const MAX_PRICE_PIECE = 40;
const PRICE_PAGE = /(?:^|\/)(?:prices?|pricing|plans?|harga|tarif)\/?$/i;
/** The front page, also in another language. A currency and a number that stand apart there are mostly in a picture of the product. */
const FRONT_PAGE = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/?)?$/i;

/**
 * Boxes next to each other that each have a heading and a price, on websites whose class names say nothing. One box alone
 * is not enough, because any text may mention money.
 */
function repeatedBoxes($: Page, ctx: ExtractContext): PageElement[] {
  const { pathname } = new URL(ctx.url);
  const onPricePage = PRICE_PAGE.test(pathname);
  const groups = new Map<PageElement, Set<PageElement>>();
  for (const tag of ["h2", "h3", "h4", "h5", "h6"]) {
    for (const heading of $(tag).toArray()) {
      if (!collapse($(heading).text()) || $(heading).closest(NOT_FOR_SALE).length > 0) continue;
      // The widest box that still belongs to this heading alone.
      const around = $(heading).parents().toArray();
      const next = around.findIndex((element) => $(element).find(tag).length > 1);
      const box = around[next - 1];
      const parent = around[next];
      if (!box || !parent) continue;
      const pieces = textPieces($, box);
      const mayBeApart = onPricePage || (!FRONT_PAGE.test(pathname) && pieces.some((piece) => PERIOD_WORDS.test(piece)));
      const showsPrice = pieces.some(
        (piece, index) =>
          piece.length <= MAX_PRICE_PIECE &&
          (hasPrice(piece, ctx.dollarCurrency) ||
            // The currency and the number are sometimes separate elements.
            (mayBeApart &&
              /^\d/.test(piece) &&
              /^\D{1,4}$/.test(pieces[index - 1] ?? "") &&
              hasPrice(`${pieces[index - 1]} ${piece}`, ctx.dollarCurrency))),
      );
      if (!showsPrice) continue;
      groups.set(parent, (groups.get(parent) ?? new Set()).add(box));
    }
  }
  const boxes = [...groups.values()].filter((group) => group.size > 1).flatMap((group) => [...group]);
  // A box around other boxes is a part of the page and not something for sale.
  return [...new Set(boxes)].filter(
    (box) =>
      !boxes.some(
        (other) =>
          other !== box &&
          $(other)
            .parents()
            .toArray()
            .some((element) => element === box),
      ),
  );
}

const NOT_AN_OFFER = `${NOT_FOR_SALE}, details, blockquote, figure`;
const COMPARED_WITH_OTHERS =
  /\b(?:vs|versus|compared? (?:to|with)|competitors?|alternatives?|others charge|dibanding(?:kan)?|kompetitor|pesaing)\b/i;
const MAX_NAME_ANCESTORS = 4;

/**
 * Boxes next to each other that each have a short name and a price, on a page about prices without headings. A picture of
 * the product looks the same, so the caller keeps only a price with a period, or one of something that is called a plan.
 */
function namedBoxes($: Page, ctx: ExtractContext): Map<PageElement, string> {
  const named = new Map<PageElement, string>();
  if (!PRICE_PAGE.test(new URL(ctx.url).pathname)) return named;
  const isOther = (piece: string) =>
    CARD_ACTION_LABEL.test(piece) || hasPrice(piece, ctx.dollarCurrency) || isUnitText(piece) || detectCurrency(`${piece} 1`) !== undefined;
  const leaves = $("body *")
    .toArray()
    .filter((element) => $(element).children().length === 0)
    .filter((element) => {
      const value = collapse($(element).text());
      return value.length <= MAX_PRICE_PIECE && hasPrice(value, ctx.dollarCurrency) && $(element).closest(NOT_AN_OFFER).length === 0;
    });
  for (const leaf of leaves) {
    for (const element of [leaf, ...$(leaf).parents().toArray()].slice(0, MAX_NAME_ANCESTORS + 1)) {
      const pieces = textPieces($, element);
      const priceAt = pieces.findIndex((piece) => hasPrice(piece, ctx.dollarCurrency));
      const name = nameBeforePrice(pieces, priceAt, isOther);
      if (!name) continue;
      named.set(element, name);
      break;
    }
  }
  const groups = new Map<PageElement, Map<PageElement, string>>();
  for (const [element, name] of named) {
    const around = [element, ...$(element).parents().toArray()];
    const holdsOther = (box: PageElement) =>
      [...named.keys()].some(
        (other) =>
          other !== element &&
          (other === box ||
            $(other)
              .parents()
              .toArray()
              .some((parent) => parent === box)),
      );
    const next = around.findIndex(holdsOther);
    const box = around[next - 1];
    const parent = around[next];
    if (box && parent) groups.set(parent, (groups.get(parent) ?? new Map<PageElement, string>()).set(box, name));
  }
  const isCompared = (parent: PageElement) =>
    [parent, ...$(parent).parents().toArray().slice(0, 3)].some((element) =>
      COMPARED_WITH_OTHERS.test($(element).find("h1, h2, h3").first().text()),
    );
  return new Map([...groups].filter(([parent, boxes]) => boxes.size > 1 && !isCompared(parent)).flatMap(([, boxes]) => [...boxes]));
}

function boxCandidates($: Page, ctx: ExtractContext): Candidate[] {
  const withHeadings = blockCandidates($, ctx, repeatedBoxes($, ctx), { titleFromHeading: true });
  if (withHeadings.some(({ price }) => price.priceType !== "quote_only")) return withHeadings;
  const names = namedBoxes($, ctx);
  const withNames = blockCandidates($, { ...ctx, notes: [] }, [...names.keys()], { names }).flatMap((candidate) => {
    const { priceType, billingUnit, amount, ...rest } = candidate.price;
    if (priceType === "quote_only" || (billingUnit === "once" && !isPlanName(candidate.title))) return [];
    if (priceType !== "fixed" || !amount?.amount || !startsAtQuantity(candidate.description)) return [candidate];
    return [{ ...candidate, price: { ...rest, billingUnit, priceType: "from" as const, minAmount: amount }, confidence: 0.6 }];
  });
  return withNames.length > 0 ? withNames : withHeadings;
}

function blockCandidates(
  $: Page,
  ctx: ExtractContext,
  elements: readonly PageElement[],
  options: { titleFromHeading?: boolean; tableNumber?: number; names?: ReadonlyMap<PageElement, string> } = {},
): Candidate[] {
  const { titleFromHeading = false, tableNumber, names } = options;
  const candidates: Candidate[] = [];
  const packageOf = (element: PageElement) => collapse($(element).attr("data-package") ?? $(element).attr("data-plan") ?? "");
  const packages = elements.map(packageOf);
  const seen = new Set<string>();
  const repeated = new Set(packages.filter((id) => seen.has(id) || !seen.add(id)));
  elements.forEach((element, containerIndex) => {
    const $el = $(element);
    const pieces = textPieces($, element);
    if (pieces.length === 0) return;

    const packageId = packageOf(element);
    // A cell of a comparison names its plan too, but its price belongs to the row.
    if (packageId && pieces.length === 1 && repeated.has(packageId)) return;
    const name = names?.get(element);
    const heading = name ?? collapse($el.find('h1, h2, h3, h4, h5, h6, [class*="__plan-badge"]').first().text());
    const titles = new Set([packageId, heading].filter(Boolean).map((value) => value.toLowerCase()));
    const { reading, used, seat } = readCardPrice(pieces, titles, collapse($el.attr("data-price") ?? ""), ctx);
    const headingIndex = pieces.indexOf(heading);
    const priceIndex = used.length > 0 ? pieces.indexOf(used[0] ?? "") : -1;
    const headingLabelsPrice = headingIndex >= 0 && (priceIndex === -1 || headingIndex < priceIndex);
    const titleText =
      ((titleFromHeading || name || headingLabelsPrice) && heading) ||
      (pieces.find(
        (value) =>
          value.length <= 80 &&
          /\p{L}/u.test(value) &&
          !CARD_ACTION_LABEL.test(value) &&
          !hasPrice(value, ctx.dollarCurrency) &&
          !CUSTOM_PRICING_PATTERN.test(value),
      ) ??
        packageId);
    if (!titleText || CARD_ACTION_LABEL.test(titleText) || (used.length === 0 && pieces.length === 1 && !packageId)) return;
    if (tableNumber !== undefined && used.length === 0 && !pieces.some((piece) => /^(custom(?: pricing)?|contact sales)$/i.test(piece)))
      return;
    if (
      tableNumber === undefined &&
      !packageId &&
      !heading &&
      reading.priceType === "quote_only" &&
      !pieces.some((piece) => CUSTOM_PRICING_PATTERN.test(piece))
    )
      return;
    if (used.length === 0 && pieces.some((value) => /^(free|gratis)$/i.test(value))) {
      ctx.notes.push("Skipped a free package without a currency.");
      return;
    }
    noteRefusal(ctx, titleText, reading);

    const billingUnit = reading.billingUnit ?? "once";
    const price = toOfferPrice(reading, billingUnit, readLocalTerms(pieces));
    const priced = price.priceType !== "quote_only";
    const extras = pieces.filter((value) => value !== titleText && value !== used[0]);
    const planId = $el.attr("data-plan");
    const locator =
      tableNumber !== undefined
        ? `table:nth-of-type(${tableNumber}) tr th:nth-child(${containerIndex + 1})`
        : $el.attr("data-package")
          ? `[data-package="${packageId.replace(/"/g, '\\"')}"]`
          : planId
            ? `[data-plan="${planId.replace(/"/g, '\\"')}"]`
            : `block:nth-of-type(${containerIndex + 1})`;
    candidates.push({
      adapter: "page_table",
      sourceKey: titleText,
      kind: kindFromBillingUnit(billingUnit),
      title: withSeat(titleText, seat),
      description: extras.length > 0 ? extras.join(", ") : titleText,
      price,
      priceIssue: reading.refusal,
      availabilityState: "unknown",
      evidence: {
        type: "page",
        url: ctx.url,
        locator,
        note: tableNumber === undefined ? "Extracted from a structured price card." : "Extracted from a plan in a comparison table header.",
        observedAt: ctx.observedAt,
      },
      confidence: priced ? (price.priceType === "fixed" ? 0.7 : 0.6) : 0.3,
    });
  });
  return candidates;
}

/** An advertised monthly figure attached to an annual charge, for review without creating a monthly offer. */
export function readAnnualPriceEvidence(html: string, url: string, observedAt: string): Array<{ plan: string; evidence: string }> {
  const $ = cheerio.load(html);
  const ctx: ExtractContext = { $, url, observedAt, notes: [], dollarCurrency: bareDollarCurrency($, url) };
  const results = new Map<string, { plan: string; evidence: string }>();
  for (const card of cardElements($, ctx)) {
    const pieces = textPieces($, card);
    const billing = pieces.findIndex((piece) => /^(?:billed|paid|charged)\s+(?:annually|yearly|per year)[.!]?$/i.test(piece));
    if (billing < 0) continue;
    const plan = collapse($(card).find('h1, h2, h3, h4, h5, h6, [class*="__plan-badge"]').first().text());
    const condition = pieces[billing];
    if (!plan || plan.length > 80 || !condition) continue;
    const before = pieces.slice(0, billing);
    const qualifier = readCardPrice(before, new Set([plan.toLowerCase()]), "", ctx);
    const at = qualifier.used.length === 1 ? before.indexOf(qualifier.used[0] ?? "") : -1;
    const previous = before[at - 1] ?? "";
    const splitCurrency = at > 0 && /^(?:[$€£]|USD|EUR|GBP)$/.test(previous);
    const displayed =
      at >= 0 && qualifier.reading.billingUnit === "per_month"
        ? joinPricePieces(before, at, splitCurrency ? at - 1 : at, new Set([plan.toLowerCase()]))
        : "";
    const evidence = displayed ? `${displayed} · ${condition}` : condition;
    if (evidence.length <= 160) results.set(`${plan}\0${evidence}`, { plan, evidence });
  }
  return [...results.values()];
}

/** A price for each piece, measure or year, as a page shows it. Never an offer, so nobody can approve or sign it. */
export interface PriceRate extends RateReading {
  title: string;
  url: string;
}

/** "Setara Rp333rb/bulan" tells what a price for a year is for each month. */
const EQUIVALENT = /^\W*(?:setara|equivalent|equals|works out|that is|i\.?e\.?)(?![a-z])/i;
/** The price behind one of these is not the price of the thing itself. */
const ON_TOP = /\b(?:extra|additional|overage|add-?ons?|surcharge|deposit|delivery|tambahan|denda|ongkir|biaya (?:kirim|antar))\b/i;
const NOT_SHOWN = "nav, header, footer, aside, dialog, [hidden], [aria-hidden='true']";

/** The one rate of a card or a cell. */
function rateOf(pieces: readonly string[], titles: ReadonlySet<string>, ctx: ExtractContext): RateReading | undefined {
  if (pieces.some(endsAfterStart)) return undefined;
  const [first, ...others] = pricedPieces(pieces, titles, ctx).filter(
    ({ piece, index }) => !EQUIVALENT.test(piece) && !EQUIVALENT.test(pieces[index - 1] ?? ""),
  );
  if (!first || others.length > 0) return undefined;
  const before = pieces[first.index - 1] ?? "";
  if (!titles.has(before.toLowerCase()) && (SAVING_TEXT.test(before) || ON_TOP.test(before))) return undefined;
  return readRateText(first.text, { dollarCurrency: ctx.dollarCurrency });
}

function cardRates($: Page, ctx: ExtractContext): PriceRate[] {
  const names = namedBoxes($, ctx);
  return [...new Set([...cardElements($, ctx), ...repeatedBoxes($, ctx), ...names.keys()])].flatMap((element) => {
    const heading = names.get(element) ?? collapse($(element).find("h1, h2, h3, h4, h5, h6").first().text());
    const title = heading || collapse($(element).attr("data-package") ?? $(element).attr("data-plan") ?? "");
    const rate = title ? rateOf(textPieces($, element), new Set([title.toLowerCase()]), ctx) : undefined;
    return rate ? [{ title, url: ctx.url, ...rate }] : [];
  });
}

function tableRates($: Page, ctx: ExtractContext): PriceRate[] {
  return $("table")
    .toArray()
    .filter((table) => $(table).closest(NOT_SHOWN).length === 0 && $(table).find("table").length === 0)
    .flatMap((table) => {
      const rows = $(table)
        .find("tr")
        .toArray()
        .map((row) =>
          $(row)
            .children("th, td")
            .toArray()
            .map((cell) => textPieces($, cell)),
        );
      const isPriced = (cell: readonly string[]) => hasPrice(cell.join(" "), ctx.dollarCurrency);
      const header = rows[0]?.some(isPriced) ? [] : (rows[0] ?? []).map((cell) => cell.join(" "));
      const about = [priceTableHeading($, table), ...header].join(" | ");
      if ([EARNED_HEADER, RECORD_HEADER, FEE_TABLE].some((pattern) => pattern.test(about))) return [];
      return rows.flatMap((cells) => {
        const at = cells.findIndex(isPriced);
        const title = cells.find((cell, index) => index !== at && /\p{L}/u.test(cell.join(" ")))?.join(" ") ?? "";
        if (!title || cells.filter(isPriced).length !== 1 || (header.length > 0 && header.length !== cells.length)) return [];
        const column = header[at] ?? "";
        const rate = OLD_PRICE_HEADER.test(column) || ON_TOP.test(column) ? undefined : rateOf(cells[at] ?? [], new Set(), ctx);
        if (!rate) return [];
        const price = FROM_HEADER.test(column) ? asStartingPrice(rate.price) : rate.price;
        return [{ title, url: ctx.url, per: rate.per, price }];
      });
    });
}

const isYear = (node: Record<string, unknown>) =>
  text(node.billingDuration) === "P1Y" || /^(?:ann|years?|yearly|annual|tahun)$/i.test(text(node.unitText) ?? text(node.unitCode) ?? "");

/** What each amount on the page is for. An empty text stands for an amount without such a unit. */
function shownUnits(ctx: ExtractContext): Map<string, Set<string>> {
  const shown = new Map<string, Set<string>>();
  for (const { text: priceText } of pricedPieces(bodyPieces(ctx), new Set(), ctx)) {
    const options = { dollarCurrency: ctx.dollarCurrency };
    const rate = readRateText(priceText, options);
    const { amount, minAmount } = rate?.price ?? readPriceText(priceText, options);
    const money = amount ?? minAmount;
    if (!money) continue;
    const key = amountKey(money);
    shown.set(key, (shown.get(key) ?? new Set()).add(JSON.stringify(rate?.per ?? [])));
  }
  return shown;
}

/** One offer in the data of the page: a price in words, or a number with its unit in the data or on the page. */
function dataRate(offerNode: Record<string, unknown>, ctx: ExtractContext, units: () => Map<string, Set<string>>): RateReading | undefined {
  const until = Date.parse(text(offerNode.priceValidUntil) ?? "");
  if (until <= Date.parse(ctx.observedAt)) return undefined;
  if (pricedInWords(offerNode, ctx)) {
    const words = priceSpecs(offerNode).map((spec) => firstText(spec.description) ?? "");
    return words.length === 1 ? readRateText(words[0] ?? "", { dollarCurrency: ctx.dollarCurrency }) : undefined;
  }
  const holders = [offerNode, ...priceSpecs(offerNode)];
  // More than one specification is more than one way to pay.
  if (holders.length > 2 || holders.some((holder) => holder.referenceQuantity !== undefined)) return undefined;
  const byYear = holders.some(isYear);
  if (!byYear && jsonLdUnit([offerNode]) !== undefined) return undefined;
  const merged = { ...holders[1], ...offerNode };
  const currency = text(merged.priceCurrency)?.toUpperCase();
  if (!currency || !isSupportedCurrency(currency)) return undefined;
  const { priceType, amount, minAmount, maxAmount, billingUnit } = readJsonLdPrice(merged, currency, ctx);
  if (priceType === "quote_only" || billingUnit || (amount ?? minAmount)?.amount === 0) return undefined;
  const named = amount ?? minAmount;
  const [unit = "[]", ...others] = byYear ? ['["year"]'] : ((named && units().get(amountKey(named))) ?? []);
  if (unit === "[]" || others.length > 0) return undefined;
  const money = { ...(amount ? { amount } : {}), ...(minAmount ? { minAmount } : {}), ...(maxAmount ? { maxAmount } : {}) };
  return { price: { priceType, ...money, tax: jsonLdTax([offerNode]) }, per: JSON.parse(unit) as string[] };
}

function dataRates($: Page, ctx: ExtractContext): PriceRate[] {
  const rates: PriceRate[] = [];
  let shown: Map<string, Set<string>> | undefined;
  const units = () => (shown ??= shownUnits(ctx));
  for (const element of $('script[type="application/ld+json"]').toArray()) {
    let parsed: unknown;
    try {
      parsed = parseJsonLd($(element).text().trim());
    } catch {
      continue;
    }
    walkJsonLd(parsed, (record) => {
      for (const offerNode of toArray(record.offers ?? record.makesOffer).filter(isRecord)) {
        const title = text(offerNode.name) ?? text(record.name);
        const rate = title ? dataRate(offerNode, ctx, units) : undefined;
        if (title && rate) rates.push({ title, url: ctx.url, ...rate });
      }
    });
  }
  return rates;
}

/** The prices of a page that are for each piece, measure or year. What visitors see comes first, then the data of the page. */
export function readPriceRates(html: string, url: string, observedAt: string): PriceRate[] {
  if ([ABOUT_OTHERS, OTHERS_SELL, NO_SHOP].some((pattern) => pattern.test(new URL(url).pathname))) return [];
  const $ = cheerio.load(html);
  const ctx: ExtractContext = { $, url, observedAt, notes: [], dollarCurrency: bareDollarCurrency($, url) };
  const found = new Map<string, PriceRate>();
  for (const rate of [...cardRates($, ctx), ...tableRates($, ctx), ...dataRates($, ctx)]) {
    const key = `${rate.title.toLowerCase()}\0${rate.per.join()}`;
    const noName = [NO_NAME, MONTH_NAME, OPEN_TIER, CARD_ACTION_LABEL].some((pattern) => pattern.test(rate.title));
    if (rate.title.length <= 80 && !noName && !found.has(key)) found.set(key, rate);
  }
  return [...found.values()];
}

function customPricingCandidates($: Page, ctx: ExtractContext): Candidate[] {
  const candidates: Candidate[] = [];
  const customTargets = $("a, button")
    .toArray()
    .map((element) => ({ element, $el: $(element) }))
    .filter(({ element, $el }) => !$(element).closest(CARD_SELECTOR).length && CUSTOM_PRICING_PATTERN.test(collapse($el.text())));
  const customLeaves =
    customTargets.length > 0
      ? customTargets
      : $("li, p, span, strong, td")
          .toArray()
          .map((element) => ({ element, $el: $(element) }))
          .filter(
            ({ element, $el }) =>
              !$(element).closest("table").length &&
              !$(element).closest(CARD_SELECTOR).length &&
              $(element).children().length === 0 &&
              CUSTOM_PRICING_PATTERN.test(collapse($el.text())),
          );
  const seenCustom = new Set<string>();
  customLeaves.forEach(({ $el }, index) => {
    const title = collapse($el.text());
    if (!title || title.length > 160 || seenCustom.has(title)) return;
    seenCustom.add(title);
    const parentText = collapse($el.parent().text());
    const description = parentText.length > title.length ? parentText : title;
    const href = collapse($el.attr("href") ?? "");
    candidates.push({
      adapter: "page_table",
      sourceKey: title,
      kind: "product",
      title,
      description,
      price: toOfferPrice(refused("there is no price"), "once"),
      priceIssue: "the page asks the buyer to contact sales",
      availabilityState: "unknown",
      evidence: {
        type: "page",
        url: ctx.url,
        locator: href ? `a[href="${href.replace(/"/g, '\\"')}"]` : `custom-pricing:nth-of-type(${index + 1})`,
        note: "Extracted from a custom pricing contact link; no number was invented.",
        observedAt: ctx.observedAt,
      },
      confidence: 0.3,
    });
    ctx.notes.push("A custom pricing link had no firm price; recorded as quote_only.");
  });

  return candidates;
}

function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return slug || "item";
}

function uniqueOfferId(sourceKey: string, used: Set<string>): string {
  const base = `offer_${slugify(sourceKey)}`.slice(0, 64).replace(/_+$/g, "");
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  for (let suffixNumber = 2; ; suffixNumber += 1) {
    const suffix = `_${suffixNumber}`;
    const candidate = `${base.slice(0, 64 - suffix.length)}${suffix}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
}

function dedupeKey(candidate: Candidate): string {
  const { price } = candidate;
  return [
    slugify(candidate.title),
    price.priceType,
    price.billingUnit,
    price.amount?.amount ?? "",
    price.amount?.currency ?? "",
    price.minAmount?.amount ?? "",
    price.minAmount?.currency ?? "",
    price.maxAmount?.amount ?? "",
    price.maxAmount?.currency ?? "",
  ].join("|");
}

/** Currency of a bare "$": US dollars, unless the page belongs to a country with its own dollar. */
function bareDollarCurrency($: Page, url: string): "USD" | null {
  const topLevel = new URL(url).hostname.split(".").pop() ?? "";
  const region = /-([a-z]{2})$/i.exec($("html").attr("lang") ?? "")?.[1]?.toLowerCase() ?? "";
  return LOCAL_DOLLAR_REGIONS.has(topLevel) || LOCAL_DOLLAR_REGIONS.has(region) ? null : "USD";
}

/** Keeps the original spelling of JSON-LD numbers, because `99.000` and `99` parse to the same value. */
function parseJsonLd(raw: string): unknown {
  return JSON.parse(raw, (_key, value: unknown, context?: { source?: string }) =>
    typeof value === "number" && context?.source ? context.source : value,
  ) as unknown;
}

const BLOCK_ELEMENTS =
  "p, li, div, section, article, small, td, th, dd, dt, h1, h2, h3, h4, h5, h6, br, caption, footer, aside, main, ul, ol";

/** Text outside price cards and table rows. Only this text may set tax and fees for the whole page. */
function pageTextBlocks($: Page, ctx: ExtractContext): string[] {
  const cards = cardElements($, ctx);
  const marked = [...cards, ...$("table tbody").toArray()];
  for (const element of marked) $(element).attr("data-xvois-priced", "");
  const body = $("body").clone();
  for (const element of marked) $(element).removeAttr("data-xvois-priced");
  body.find("[data-xvois-priced], script, style, template, noscript, del, s").remove();
  body.find(BLOCK_ELEMENTS).each((_index, element) => {
    $(element).before("\n").after("\n");
  });
  return body
    .text()
    .split("\n")
    .map(collapse)
    .filter((value) => value.length > 0);
}

function languageAlternates($: Page, url: string): string[] {
  const alternates: string[] = [];
  $('link[rel="alternate"][hreflang]').each((_index, element) => {
    try {
      alternates.push(new URL($(element).attr("href") ?? "", url).toString());
    } catch {
      // A broken link says nothing about the page.
    }
  });
  return alternates;
}

/**
 * Extracts offers from untrusted HTML: Schema.org JSON-LD (Product, Service, rooms, and other
 * priced items) and HTML pricing tables. Every offer is validated against the Offer schema before
 * it is returned. Ambiguous prices become quote_only with low confidence.
 */
/** Last look at a price that was read well, but may not be what a buyer pays this seller. */
function checkMeaning(candidate: Candidate, ctx: ExtractContext): Candidate[] {
  const { price, sourceKey, adapter, title, description } = candidate;
  if ([NO_NAME, MONTH_NAME].some((pattern) => pattern.test(title.replace(/ · per \p{L}+$/u, "")))) return [];
  if (price.priceType === "quote_only") return [candidate];
  if (adapter === "page_table" && [ABOUT_OTHERS, OTHERS_SELL, NO_SHOP].some((pattern) => pattern.test(new URL(ctx.url).pathname)))
    return [];
  const amount = price.amount ?? price.minAmount;
  if (!amount?.amount) return [candidate];
  const refuse = (refusal: string): Candidate[] => {
    noteRefusal(ctx, title, refused(refusal));
    return [{ ...candidate, price: toOfferPrice(refused(refusal, price.tax), price.billingUnit), priceIssue: refusal }];
  };
  if (adapter === "page_table" && OPEN_TIER.test(sourceKey)) return refuse("the price is for another quantity or period");
  if (price.billingUnit === "per_month" && YEAR_BILLING.test(title)) return refuse(PAID_BY_YEAR);
  if (adapter === "schema_org" && price.billingUnit === "per_month") {
    const shown = shownPerMonth(amount, ctx);
    if (shown?.byYear) return refuse(PAID_BY_YEAR);
    const [seat, ...others] = shown?.seats ?? [];
    return [seat && others.length === 0 && !/ · per \p{L}+$/u.test(title) ? { ...candidate, title: withSeat(title, seat) } : candidate];
  }
  if (price.billingUnit !== "once") return [candidate];
  const once = ONE_TIME_WORDS.test(`${title} ${description}`);
  const domain = DOMAIN_ENDING.test(sourceKey) || DOMAIN_ENDING.test(title) || (price.priceType === "range" && /\bdomains?\b/i.test(title));
  if (domain && !once) return refuse(PERIOD_NOT_CLEAR);
  if (adapter !== "page_table" || once) return [candidate];
  ctx.subscriptions ??= PRICE_PAGE.test(new URL(ctx.url).pathname) && SELLS_SUBSCRIPTIONS.test(bodyPieces(ctx).join(" "));
  return REPEATING.test(title) || isShownPerMonth(amount, ctx) || ctx.subscriptions ? refuse(PERIOD_NOT_CLEAR) : [candidate];
}

export function extractOffers(html: string, url: string, options: ExtractOffersOptions = {}): ExtractedOffers {
  const observedAt = options.now ?? new Date().toISOString();
  const observedMs = Date.parse(observedAt);
  if (!Number.isFinite(observedMs)) {
    throw new XvoisError("VALIDATION_FAILED", `Offer extraction timestamp is invalid: ${observedAt}`);
  }
  try {
    new URL(url);
  } catch {
    throw new XvoisError("INVALID_URL", `Not a valid URL: ${url}`);
  }
  const ttlSeconds = clampInt(options.offerTtlSeconds ?? DEFAULT_OFFER_TTL_SECONDS, 1, 315_360_000);
  const maxOffers = clampInt(options.maxOffers ?? DEFAULT_MAX_OFFERS, 1, 5000);
  const validUntil = new Date(observedMs + ttlSeconds * 1000).toISOString();

  const $ = cheerio.load(html);
  const ctx: ExtractContext = { url, observedAt, notes: [], dollarCurrency: bareDollarCurrency($, url), $ };

  const jsonLd: Candidate[] = [];
  $('script[type="application/ld+json"]').each((_index, element) => {
    const raw = $(element).text().trim();
    if (!raw) return;
    let parsed: unknown;
    try {
      parsed = parseJsonLd(raw);
    } catch {
      return;
    }
    walkJsonLd(parsed, (record) => {
      const types = nodeTypes(record);
      const hasOffers = "offers" in record || "makesOffer" in record;
      const isPricedType = types.some((type) => type === "Product" || type === "Service" || BOOKING_TYPES.has(type));
      if (!hasOffers && !isPricedType) return;
      jsonLd.push(...jsonLdCandidatesFromParent(record, ctx));
    });
  });

  const table = tableCandidates($, ctx);
  const cards = cardElements($, ctx);
  // The least certain way to read a page. It must not answer what a better source left open on purpose. A range in the data
  // names no price, so it leaves nothing open, but it has to hold every price that is found.
  const cardOffers = blockCandidates($, ctx, cards);
  // The same holds for data that gives the price only in words.
  const ranges = jsonLd.map(({ range }) => range);
  const boxes = (
    cardOffers.length + table.length === 0 && jsonLd.every(({ range, inWords }) => range || inWords) ? boxCandidates($, ctx) : []
  ).filter(({ price }) => ranges.length === 0 || price.priceType !== "quote_only");
  const outside = boxes.some(({ price: { amount, minAmount } }) => {
    const money = amount ?? minAmount;
    return (
      money && ranges.some((range) => range && (money.currency !== range.currency || money.amount < range.min || money.amount > range.max))
    );
  });
  const answered = new Set(outside ? [] : boxes.map(({ title }) => slugify(title)));
  const data = jsonLd.filter(({ inWords, title }) => !inWords || !answered.has(slugify(title)));
  const blocks = [...cardOffers, ...(outside ? [] : boxes), ...customPricingCandidates($, ctx)];
  const candidates = [...data, ...table, ...blocks].flatMap((candidate) => checkMeaning(candidate, ctx));
  // A same-plan price explicitly labelled "from" qualifies a bare amount elsewhere on the page.
  const floorKey = (candidate: Candidate, amount: Money) =>
    JSON.stringify([slugify(candidate.title), candidate.price.billingUnit, amount.currency, amount.amount]);
  const startingPrices = new Set(
    candidates.flatMap((candidate) =>
      candidate.price.priceType === "from" && candidate.price.minAmount ? [floorKey(candidate, candidate.price.minAmount)] : [],
    ),
  );
  const byKey = new Map<string, Candidate>();
  for (const candidate of candidates) {
    if (candidate.price.priceType === "fixed" && candidate.price.amount && startingPrices.has(floorKey(candidate, candidate.price.amount)))
      continue;
    const key = dedupeKey(candidate);
    const existing = byKey.get(key);
    if (existing) existing.price = { ...existing.price, ...mergeTerms(existing.price, candidate.price) };
    else byKey.set(key, candidate);
  }
  const pageTerms = readPriceTerms(pageTextBlocks($, ctx));
  const unique = [...byKey.values()].map((candidate) => ({
    ...candidate,
    price: { ...candidate.price, ...mergeTerms(candidate.price, pageTerms) },
  }));
  unique.sort((a, b) => b.confidence - a.confidence || a.sourceKey.localeCompare(b.sourceKey) || a.adapter.localeCompare(b.adapter));
  const selected = unique.slice(0, maxOffers);
  const usedIds = new Set<string>();
  const offers = selected.map((candidate) => {
    const id = uniqueOfferId(candidate.sourceKey, usedIds);
    return parseOffer({
      schemaVersion: OFFERS_SCHEMA_VERSION,
      id,
      revision: 1,
      kind: candidate.kind,
      title: candidate.title,
      description: candidate.description,
      price: candidate.price,
      availability: { state: candidate.availabilityState, checkedAt: observedAt },
      terms: candidate.priceIssue ? { notes: [candidate.priceIssue] } : {},
      requestSchema: {},
      source: { adapter: candidate.adapter, url, sourceKey: candidate.sourceKey },
      evidence: [candidate.evidence],
      confidence: candidate.confidence,
      observedAt,
      validUntil:
        candidate.priceValidUntil !== undefined && candidate.priceValidUntil < Date.parse(validUntil)
          ? new Date(candidate.priceValidUntil).toISOString()
          : validUntil,
      status: "discovered",
    });
  });
  return { offers, notes: ctx.notes, alternates: languageAlternates($, url) };
}
