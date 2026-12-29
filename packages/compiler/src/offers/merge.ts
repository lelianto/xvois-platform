import { ONE_TIME_WORDS, PERIOD_NOT_CLEAR } from "./extract.js";
import { mergeTerms } from "./price-terms.js";
import type { Offer } from "./schema.js";

export interface PageOffers {
  url: string;
  offers: readonly Offer[];
  /** Other language versions of the page, from `hreflang` links. */
  alternates?: readonly string[];
}

const LANGUAGE_SEGMENT = /^\/(?:id|en|ms|zh|ja|ko|th|vi|fr|de|es|pt|nl|it|ar|hi|ru|tr|pl)(?:[-_][a-z]{2})?(?=\/|$)/i;
const LANGUAGE_PARAMS = ["lang", "language", "locale", "hl"];

function hasLanguageSegment(url: string): boolean {
  return LANGUAGE_SEGMENT.test(new URL(url).pathname);
}

/** Address of a page without its language, so `/id/pricing` and `/pricing` are the same page. */
function neutralUrl(raw: string): string {
  const url = new URL(raw);
  for (const name of LANGUAGE_PARAMS) url.searchParams.delete(name);
  const path = url.pathname.replace(LANGUAGE_SEGMENT, "").replace(/\/+$/, "");
  return `${url.origin}${path}${url.search}`;
}

/** Everything that decides what a buyer pays for, except tax and fees, which are merged instead. */
function priceKey({ price, requestSchema, terms }: Offer): string {
  return JSON.stringify([
    price.priceType,
    price.billingUnit,
    price.amount ?? null,
    price.minAmount ?? null,
    price.maxAmount ?? null,
    requestSchema,
    terms.cancellation ?? null,
  ]);
}

function commercialKey(offer: Offer): string {
  return JSON.stringify([offer.kind, offer.title.trim().toLowerCase(), offer.source.sourceKey.trim().toLowerCase(), priceKey(offer)]);
}

function locatorOf(offer: Offer): string {
  return offer.evidence[0]?.locator ?? "";
}

/** Merges two readings of one offer. The first keeps its identity. */
function mergeOffer(kept: Offer, other: Offer): Offer {
  const terms = mergeTerms(kept.price, other.price);
  const soldOut = other.availability.state === "out_of_stock" || kept.availability.state === "unknown";
  return {
    ...kept,
    price: { ...kept.price, ...terms },
    availability: soldOut ? other.availability : kept.availability,
    validUntil: Date.parse(other.validUntil) < Date.parse(kept.validUntil) ? other.validUntil : kept.validUntil,
  };
}

/** `[data-package="start_id"]` next to `[data-package="start"]` is the second language of one card. */
function mergeLanguagesOnPage(offers: readonly Offer[]): Offer[] {
  const merged: Offer[] = [...offers];
  for (const offer of offers) {
    const base = /^(\[data-(?:package|plan)=".+)[_-](?:id|en)"\]$/.exec(locatorOf(offer))?.[1];
    if (!base) continue;
    const target = merged.findIndex((item) => locatorOf(item) === `${base}"]` && priceKey(item) === priceKey(offer));
    const own = merged.indexOf(offer);
    if (target < 0 || own < 0) continue;
    merged[target] = mergeOffer(merged[target] as Offer, offer);
    merged.splice(own, 1);
  }
  return merged;
}

/** Pairs a translated page with the page already kept. Each kept offer matches at most one translated offer. */
function mergeTranslation(kept: Offer[], translated: readonly Offer[]): Offer[] {
  const result = [...kept];
  const free = new Set(result.keys());
  const rest: Offer[] = [];
  const match = (offer: Offer, matches: (candidate: Offer) => boolean): boolean => {
    for (const index of free) {
      const candidate = result[index] as Offer;
      if (priceKey(candidate) !== priceKey(offer) || !matches(candidate)) continue;
      result[index] = mergeOffer(candidate, offer);
      free.delete(index);
      return true;
    }
    return false;
  };
  for (const offer of translated) {
    const sameSource = (candidate: Offer) => candidate.source.sourceKey.toLowerCase() === offer.source.sourceKey.toLowerCase();
    if (!match(offer, sameSource) && !match(offer, (candidate) => locatorOf(candidate) === locatorOf(offer))) rest.push(offer);
  }
  // Without a shared key or place, a price that appears once on each page is the same offer.
  const unmatched: Offer[] = [];
  for (const offer of rest) {
    const alone = rest.filter((item) => priceKey(item) === priceKey(offer)).length === 1;
    const targets = [...free].filter((index) => priceKey(result[index] as Offer) === priceKey(offer));
    if (!alone || targets.length !== 1 || !match(offer, () => true)) unmatched.push(offer);
  }
  return [...result, ...unmatched];
}

function assignUniqueId(id: string, used: Set<string>): string {
  let candidate = id;
  for (let suffixNumber = 2; used.has(candidate); suffixNumber += 1) {
    const suffix = `_${suffixNumber}`;
    candidate = `${id.slice(0, 64 - suffix.length)}${suffix}`;
  }
  used.add(candidate);
  return candidate;
}

const amountOf = ({ price }: Offer) => (price.amount ?? price.maxAmount ?? price.minAmount)?.amount ?? 0;
const isPaidMonthly = (offer: Offer) => offer.price.billingUnit === "per_month" && amountOf(offer) > 0;

/** On a website that sells by month, a number in a card without a period can be a monthly price or an example. */
function withClearPeriod(offer: Offer): Offer {
  const { price, source, terms } = offer;
  const clear = (source.adapter !== "page_table" && price.priceType !== "range") || price.billingUnit !== "once" || amountOf(offer) === 0;
  if (clear || ONE_TIME_WORDS.test(`${offer.title} ${offer.description}`)) return offer;
  return {
    ...offer,
    price: { priceType: "quote_only", billingUnit: "once", tax: price.tax, fees: price.fees },
    terms: { ...terms, notes: [...terms.notes, PERIOD_NOT_CLEAR] },
  };
}

/**
 * Combines the offers of all crawled pages into one list without duplicates, sorted by id. Language copies of
 * a page count as one page, and the copy without a language in its address gives the offer its identity.
 */
export function mergeSiteOffers(given: readonly PageOffers[], options: { maxOffers?: number } = {}): Offer[] {
  const pages = given.some(({ offers }) => offers.some(isPaidMonthly))
    ? given.map((page) => ({ ...page, offers: page.offers.map(withClearPeriod) }))
    : given;
  const groups: Array<{ addresses: Set<string>; pages: PageOffers[] }> = [];
  for (const page of pages) {
    const addresses = [page.url, ...(page.alternates ?? [])].map(neutralUrl);
    const linked = groups.filter((group) => addresses.some((address) => group.addresses.has(address)));
    const [target] = linked;
    if (target) {
      for (const address of addresses) target.addresses.add(address);
      target.pages.push(page);
    } else {
      groups.push({ addresses: new Set(addresses), pages: [page] });
    }
  }

  const byKey = new Map<string, Offer>();
  for (const group of groups) {
    const ordered = [...group.pages].sort((a, b) => Number(hasLanguageSegment(a.url)) - Number(hasLanguageSegment(b.url)));
    let offers: Offer[] = [];
    for (const page of ordered) {
      const own = mergeLanguagesOnPage(page.offers);
      offers = offers.length === 0 ? own : mergeTranslation(offers, own);
    }
    for (const offer of offers) {
      const key = commercialKey(offer);
      const existing = byKey.get(key);
      if (!existing) byKey.set(key, offer);
      else if (existing.price.tax.treatment === "unknown" && offer.price.tax.treatment !== "unknown") {
        byKey.set(key, mergeOffer(offer, existing));
      } else byKey.set(key, mergeOffer(existing, offer));
    }
  }

  const used = new Set<string>();
  return [...byKey.values()]
    .sort((a, b) => b.confidence - a.confidence || a.id.localeCompare(b.id))
    .slice(0, options.maxOffers)
    .map((offer) => ({ ...offer, id: assignUniqueId(offer.id, used) }))
    .sort((a, b) => a.id.localeCompare(b.id));
}
