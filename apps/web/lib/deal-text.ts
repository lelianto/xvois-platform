import type { DealMoney, DealPrice, DealTerms } from "@xvois/onboarding/contract";
import { formatMoney } from "./quote-check";

export const percentText = (bps: number): string => `${bps / 100}%`;

/** For example "USD 90.00 per user a month". */
export const perUnitText = (amount: DealMoney, unit: string, monthly: boolean): string =>
  `${formatMoney(amount)} per ${unit}${monthly ? " a month" : ""}`;

/** What the total is for. */
export const periodText = ({ payment }: DealTerms, monthly: boolean): string =>
  !monthly ? "in total" : payment === "yearly" ? "for a year, paid in advance" : "a month";

export const termsText = ({ quantity, payment }: DealTerms, unit: string, monthly: boolean): string =>
  `${quantity.toLocaleString("en-US")} × ${unit}${monthly ? (payment === "yearly" ? ", paid a year in advance" : ", paid every month") : ""}`;

/** What it takes to get a better price, and the price. */
export function betterText(now: DealTerms, better: { price: DealPrice }, unit: string, monthly: boolean): string {
  const { price } = better;
  const steps = [
    ...(price.quantity === now.quantity ? [] : [`take ${price.quantity.toLocaleString("en-US")}`]),
    ...(price.payment === now.payment ? [] : ["pay a year in advance"]),
  ].join(" and ");
  return `${steps.charAt(0).toUpperCase()}${steps.slice(1)}: ${perUnitText(price.perUnit, unit, monthly)}`;
}

/** Reads "10" or "12.5" as hundredths of a percent. Empty is undefined. */
export function parsePercent(text: string): number | undefined | "invalid" {
  const value = text.trim().replace(/\s*%$/, "").replace(",", ".");
  if (value === "") return undefined;
  return /^\d{1,2}(\.\d{1,2})?$/.test(value) ? Math.round(Number(value) * 100) : "invalid";
}

export function parseQuantity(text: string): number | undefined {
  const value = text.trim();
  return /^[1-9]\d{0,4}$/.test(value) && Number(value) <= 80_000 ? Number(value) : undefined;
}

/** The start of the line under a total. */
export function periodLabel(terms: DealTerms, monthly: boolean): string {
  const text = periodText(terms, monthly);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export const looksLikeContact = (text: string): boolean => /^\S+@\S+\.\S+$/.test(text) || /^\+?[\d ()-]{8,24}$/.test(text);
