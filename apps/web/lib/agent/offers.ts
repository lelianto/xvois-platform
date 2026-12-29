import { AgentError, isRecord } from "./network";

/** Prices published at /.well-known/xvois-offers.json, on this site or a partner's. */
export interface PublishedOffer {
  id: string;
  title: string;
  priceText: string;
  availability: string;
  observedAt: string;
  validUntil: string;
}

export interface PublishedOffers {
  offers: PublishedOffer[];
  expired: number;
  invalid: number;
}

export const BILLING: Record<string, string> = {
  once: "one-time",
  per_night: "per night",
  per_hour: "per hour",
  per_person: "per person",
  per_month: "per month",
};
// Same digits as currencyExponent in @xvois/compiler, which writes the amounts. That package cannot be
// imported here because it would bring the crawler into the browser. A test compares the two.
const NO_DECIMALS = new Set("BIF CLP DJF GNF IDR ISK JPY KMF KRW PYG RWF UGX UYI VND VUV XAF XOF XPF".split(" "));
const THREE_DECIMALS = new Set("BHD IQD JOD KWD LYD OMR TND".split(" "));
const MAX_OFFERS = 200;

export function minorUnitDigits(currency: string): number {
  if (NO_DECIMALS.has(currency)) return 0;
  return THREE_DECIMALS.has(currency) ? 3 : 2;
}

function moneyText(value: unknown): string | null {
  if (!isRecord(value) || !Number.isSafeInteger(value.amount) || (value.amount as number) < 0) return null;
  if (typeof value.currency !== "string" || !/^[A-Z]{3}$/.test(value.currency)) return null;
  const digits = minorUnitDigits(value.currency);
  const amount = (value.amount as number) / 10 ** digits;
  return `${value.currency} ${amount.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

/** Says only what the file states. Offer 0.1.0 without a rate does not say whether tax is added. */
function taxText(tax: unknown): string {
  if (!isRecord(tax)) return "";
  const rate = typeof tax.ratePercent === "number" ? `${tax.ratePercent}% ` : "";
  if (tax.included === true || tax.treatment === "included") return `, ${rate}tax included`;
  if (tax.treatment === "excluded" || (tax.included === false && rate)) return `, ${rate}tax not included`;
  return "";
}

function feeText(fees: unknown): string {
  const labels = (Array.isArray(fees) ? fees : [])
    .filter((fee): fee is Record<string, unknown> => isRecord(fee) && fee.paidBy !== "seller" && typeof fee.label === "string")
    .map((fee) => String(fee.label).slice(0, 80));
  return labels.length > 0 ? `, plus fees: ${labels.join(", ")}` : "";
}

function priceText(price: unknown): string | null {
  if (!isRecord(price)) return null;
  if (price.priceType === "quote_only") return "No public price. Ask the seller.";
  const unit = typeof price.billingUnit === "string" ? BILLING[price.billingUnit] : undefined;
  if (!unit) return null;
  let base: string | null = null;
  if (price.priceType === "fixed") base = moneyText(price.amount);
  if (price.priceType === "from") {
    const from = moneyText(price.minAmount);
    base = from && `From ${from}`;
  }
  if (price.priceType === "range") {
    const [from, to] = [moneyText(price.minAmount), moneyText(price.maxAmount)];
    base = from && to && `${from} to ${to}`;
  }
  return base && `${base} ${unit}${taxText(price.tax)}${feeText(price.fees)}`;
}

function hostOf(site: unknown): string | null {
  try {
    return isRecord(site) && typeof site.url === "string" ? new URL(site.url).host : null;
  } catch {
    return null;
  }
}

/** Keeps offers that are complete and still valid, and counts the rest. */
export function parsePublishedOffers(raw: unknown, options: { host: string; now: number }): PublishedOffers {
  if (!isRecord(raw) || hostOf(raw.site) !== options.host) {
    throw new AgentError("INVALID_OFFERS", "The offers file describes another site.");
  }
  if (!Array.isArray(raw.offers)) throw new AgentError("INVALID_OFFERS", "The offers file has no list of offers.");
  const result: PublishedOffers = { offers: [], expired: 0, invalid: 0 };
  for (const item of raw.offers.slice(0, MAX_OFFERS)) {
    const text = isRecord(item) ? priceText(item.price) : null;
    const validUntil = isRecord(item) ? Date.parse(String(item.validUntil)) : Number.NaN;
    if (!isRecord(item) || !text || Number.isNaN(validUntil) || typeof item.id !== "string" || typeof item.title !== "string") {
      result.invalid += 1;
    } else if (validUntil <= options.now) {
      result.expired += 1;
    } else {
      const state = isRecord(item.availability) && typeof item.availability.state === "string" ? item.availability.state : "unknown";
      result.offers.push({
        id: item.id.slice(0, 120),
        title: item.title.slice(0, 200),
        priceText: text,
        availability: state.slice(0, 40),
        observedAt: String(item.observedAt ?? "").slice(0, 40),
        validUntil: String(item.validUntil),
      });
    }
  }
  return result;
}

/** What an agent sees when it calls list_published_offers. */
export function offersForModel(site: string, published: PublishedOffers): string {
  return JSON.stringify({
    site,
    offers: published.offers,
    ...(published.expired > 0 ? { expiredOffersLeftOut: published.expired } : {}),
    ...(published.invalid > 0 ? { unreadableOffersLeftOut: published.invalid } : {}),
  });
}
