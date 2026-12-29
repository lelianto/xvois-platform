import type { Quote } from "@xvois/trust";

/** The wording is part of the seller-signed quote for owner-approved email packs. */
export const emailPackCondition = (emailsPerPack: number): string => `One pack includes ${emailsPerPack} emails.`;

export interface OfferComparisonRequest {
  emails: number;
  period: "once" | "per_month";
  currency: string;
  /** Currency minor units. */
  maxTotal: number;
}

export interface ComparedOffer {
  domain: string;
  title: string;
  source: string;
  keyUrl: string;
  packs: number;
  includedEmails: number;
  quote: Quote;
}

export interface OfferComparisonResult {
  firm: ComparedOffer[];
  estimates: ComparedOffer[];
  coverage: { sellers: number; checked: number; timedOut: number; unavailable: number };
}
