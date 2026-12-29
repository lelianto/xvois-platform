import type { Offer } from "@xvois/compiler";
import { type BuyLinks, buyLinkFor } from "@xvois/onboarding/buy-links";
import { BILLING, minorUnitDigits } from "./agent/offers";
import { formatMoney } from "./quote-check";
import { plainText, webAddress } from "./sites-client";

/** One row on the quote desk. */
export interface DeskOffer {
  id: string;
  title: string;
  description: string;
  /** Null when the seller publishes no single price, so no quote can be made. */
  price: string | null;
  /** Of the price. Null without one. */
  currency: string | null;
  billing: string;
  tax: string;
  /** Null when the source is not a web address. */
  sourceUrl: string | null;
  /** Where the seller sells it. Null when the owner gave no address. */
  buyUrl: string | null;
}

export function offerDescription(offer: Pick<Offer, "title" | "description">): string {
  const description = plainText(offer.description ?? "").trim();
  return description.toLowerCase() === plainText(offer.title).trim().toLowerCase() ? "" : description;
}

export function sellerSiteUrl(domain: string, address?: string): string | undefined {
  if (!address || !URL.canParse(address)) return undefined;
  const url = new URL(address);
  return url.protocol === "https:" && url.host === domain && !url.username && !url.password ? url.origin + "/" : undefined;
}

export function toDeskOffers(offers: readonly Offer[], buyLinks?: BuyLinks): DeskOffer[] {
  return offers
    .map((offer) => ({
      amount: offer.price.priceType === "fixed" ? offer.price.amount : undefined,
      offer,
    }))
    .sort((a, b) => (a.amount?.amount ?? Number.MAX_SAFE_INTEGER) - (b.amount?.amount ?? Number.MAX_SAFE_INTEGER))
    .map(({ offer, amount }) => ({
      id: offer.id,
      title: plainText(offer.title),
      description: offerDescription(offer),
      price: amount ? formatMoney(amount) : null,
      currency: amount?.currency ?? null,
      billing: BILLING[offer.price.billingUnit] ?? "",
      tax:
        offer.price.tax?.treatment === "included"
          ? "Tax included"
          : offer.price.tax?.treatment === "excluded"
            ? "Tax added separately"
            : "Tax inclusion is unknown",
      sourceUrl: webAddress(offer.source.url) ?? null,
      buyUrl: buyLinkFor(buyLinks, offer.id) ?? null,
    }));
}

/**
 * Reads an amount typed the way this site shows it, in the smallest unit of the currency. "500.000" is rupiah and
 * "1,250.50" is dollars. A currency without decimals takes both separators. Anything unclear is invalid, never guessed.
 */
export function parseLimit(text: string, currency: string): number | null | "invalid" {
  const value = text.trim();
  if (value === "") return null;
  const prefix = currency === "IDR" ? /^(rp|idr)\.?\s*/i : new RegExp(`^${currency}\\s*`, "i");
  const typed = value.replace(prefix, "");
  const digits = minorUnitDigits(currency);
  const pattern = digits === 0 ? /^(\d{1,3}(?:[.,]\d{3})+|\d+)$/ : /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?$/;
  const [, whole, fraction = ""] = pattern.exec(typed) ?? [];
  if (whole === undefined || fraction.length > digits) return "invalid";
  const amount = Number(whole.replace(/[.,]/g, "") + fraction.padEnd(digits, "0"));
  return Number.isSafeInteger(amount) && amount > 0 ? amount : "invalid";
}

/** An example of a limit in this currency, as `parseLimit` reads it. */
export function limitExample(currency: string): string {
  if (currency === "IDR") return "500.000";
  const digits = minorUnitDigits(currency);
  return (500).toLocaleString("en-US", { minimumFractionDigits: digits });
}
