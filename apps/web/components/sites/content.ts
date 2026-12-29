import type { ContentPart, OfferItem, OwnerStatement, PageItem, SiteDetails } from "@xvois/onboarding/contract";
import { minorUnitDigits } from "@/lib/agent/offers";

type Content = Pick<SiteDetails, "pages" | "offers">;

export interface ContentChanges {
  /** What an item said before, by its key. */
  changed: ReadonlyMap<string, PageItem | OfferItem>;
  added: ReadonlySet<string>;
  /** Titles of items that are not on the website any more. */
  removed: readonly string[];
}

export const NO_CHANGES: ContentChanges = { changed: new Map(), added: new Set(), removed: [] };

export const keyOf = (item: PageItem | OfferItem): string => ("id" in item ? `offer ${item.id}` : `page ${item.url}`);
/** A choice belongs to one exact text. When the website changes, the choice does not carry over. */
export const choiceOf = (item: PageItem | OfferItem): string => `${keyOf(item)} ${item.fingerprint}`;

export function compareContent(before: Content, after: Content): ContentChanges {
  const old = new Map([...before.pages, ...before.offers].map((item) => [keyOf(item), item]));
  const now = new Map([...after.pages, ...after.offers].map((item) => [keyOf(item), item]));
  const changed = new Map<string, PageItem | OfferItem>();
  const added = new Set<string>();
  for (const [key, item] of now) {
    const earlier = old.get(key);
    if (!earlier) added.add(key);
    else if (earlier.fingerprint !== item.fingerprint) changed.set(key, earlier);
  }
  return { changed, added, removed: [...old].filter(([key]) => !now.has(key)).map(([, item]) => item.title) };
}

/** The items that the owner is sent to: a description that waits, or what is not approved while something here waits. */
export function itemsToCheck(site: SiteDetails, part: ContentPart): ReadonlySet<string> {
  const described = part === "prices" ? site.offers.filter((offer) => offer.descriptionWaits) : [];
  const items = part === "prices" ? site.offers.filter((offer) => offer.approvable) : site.pages;
  const open = site.toCheck[part] > described.length ? items.filter((item) => !item.approved) : [];
  return new Set([...described, ...open].map(keyOf));
}

/** What changed, apart for each menu. */
export const compareParts = (before: Content, after: Content): Record<ContentPart, ContentChanges> => ({
  prices: compareContent({ ...before, pages: [] }, { ...after, pages: [] }),
  pages: compareContent({ ...before, offers: [] }, { ...after, offers: [] }),
});

export const joinChanges = ({ prices, pages }: Record<ContentPart, ContentChanges>): ContentChanges => ({
  changed: new Map([...prices.changed, ...pages.changed]),
  added: new Set([...prices.added, ...pages.added]),
  removed: [...prices.removed, ...pages.removed],
});

export const hasChanges = ({ changed, added, removed }: ContentChanges) => changed.size + added.size + removed.length > 0;

export const TAX_TEXT: Record<OfferItem["tax"], string> = {
  included: "Tax is included",
  excluded: "Tax is added",
  unknown: "The website does not say whether tax is included",
};

export const PERIOD_TEXT = { once: "one time", month: "per month", year: "per year" } as const;

const CURRENCIES = new Set(Intl.supportedValuesOf("currency"));
export const isCurrency = (code: string): boolean => CURRENCIES.has(code);

/** The most that one price can be, in the smallest unit. The API refuses more. */
const MAX_AMOUNT = 1_000_000_000_000;

/**
 * Reads a typed amount into the smallest unit of the currency. `1.250` can mean two things in dollars, so it is refused
 * and not guessed.
 */
export function parseAmount(text: string, currency: string): number | undefined {
  const digits = minorUnitDigits(currency);
  const value = text.trim().replace(/\s/g, "");
  const grouped = /^\d{1,3}(?:([.,])\d{3})(?:\1\d{3})*$/.test(value);
  if (digits === 0) {
    if (!grouped && !/^\d+$/.test(value)) return undefined;
    return safe(value.replace(/[.,]/g, ""));
  }
  const parts = /^(\d+|\d{1,3}(?:,\d{3})+(?=\.|$)|\d{1,3}(?:\.\d{3})+(?=,|$))(?:[.,](\d+))?$/.exec(value);
  const oneSeparator = (value.match(/[.,]/g) ?? []).length === 1;
  if (!parts || (grouped && oneSeparator && digits !== 3)) return undefined;
  const fraction = parts[2] ?? "";
  if (fraction.length > digits) return undefined;
  return safe(`${(parts[1] ?? "").replace(/[.,]/g, "")}${fraction.padEnd(digits, "0")}`);
}

function safe(digits: string): number | undefined {
  const amount = Number(digits);
  return amount > 0 && amount <= MAX_AMOUNT ? amount : undefined;
}

export function describeStatement(statement: OwnerStatement): string {
  if (statement.kind === "fact") return statement.text;
  if (statement.kind === "tax") return statement.included ? "Tax is included" : "Tax is added";
  if (statement.kind === "fee") return `Fee paid by the ${statement.paidBy}`;
  if (statement.kind === "link") return `${statement.offerId ? "Buy link for one price" : "Buy link for all prices"}: ${statement.to}`;
  const { title, amount, currency, period } = statement;
  const digits = minorUnitDigits(currency);
  const value = (amount / 10 ** digits).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${title}: ${currency} ${value} ${PERIOD_TEXT[period]}`;
}
