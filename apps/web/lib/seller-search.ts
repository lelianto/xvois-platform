import type { Glance } from "@xvois/onboarding/contract";
import { call, readAddress } from "@/lib/sites-client";

export const SEARCH_CURRENCIES = ["USD", "EUR", "GBP", "IDR"] as const;
export const SEARCH_UNITS = ["once", "per_month", "per_night", "per_hour", "per_person"] as const;
export const VOIS_CHAT_PATH = "/vois";

export interface SearchBudget {
  amount: number;
  currency: (typeof SEARCH_CURRENCIES)[number];
  billingUnit: (typeof SEARCH_UNITS)[number];
}

/** An agent that a buyer can ask. Its prices are approved by the owner. */
export interface FoundAgent {
  domain: string;
  name: string;
  offers: Array<{ title: string; price: string; quoteOfferId?: string }>;
  otherCurrencies?: string[];
}

/** A website that has not joined. `url` is the page that was found. */
export interface OtherWebsite {
  host: string;
  url: string;
  title: string;
}

/** `skipped`: a registered agent matched. `off`: no search engine is configured. */
export type WebState = "searched" | "skipped" | "off" | "limited" | "failed";

/** Without an agent and without a website, XVOIS does not show that address. */
export type SearchResult =
  | { kind: "address"; host: string; agent?: FoundAgent; websites: OtherWebsite[] }
  | { kind: "need"; agents: FoundAgent[]; websites: OtherWebsite[]; articles: OtherWebsite[]; web: WebState; otherCurrencies?: string[] };

/** The page of a website that somebody typed, or undefined when the text is a need. Without the part behind `?`. */
export function siteAddress(text: string): string | undefined {
  const found = readAddress(text);
  if ("error" in found) return undefined;
  const { origin, pathname, hostname } = new URL(found.url);
  // `3.5` is a number that a browser reads as the address of a computer.
  if (/^[\d.]+$/.test(hostname)) return undefined;
  return `${origin}${pathname}`;
}

export const searchSellers = (text: string, signal: AbortSignal, budget?: SearchBudget) =>
  call<SearchResult>("POST", "/api/search", { text, ...(budget ? { budget } : {}) }, signal);

/** Reads the prices of one website now. This can take some seconds. */
export const glanceAt = (url: string, signal: AbortSignal) => call<Glance>("POST", "/api/search/website", { url }, signal);

export const searchPath = (address: string) => `${VOIS_CHAT_PATH}?q=${encodeURIComponent(address)}`;
