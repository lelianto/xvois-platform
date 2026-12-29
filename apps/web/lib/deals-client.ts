import type {
  BuyerDeal,
  BuyerDealStep,
  DealEstimate,
  DealRule,
  DealTerms,
  OwnerDeal,
  OwnerDeals,
  OwnerDealStep,
} from "@xvois/onboarding/contract";
import type { Quote } from "@xvois/trust";
import { call, siteApi } from "./sites-client";

export interface DealAnswer {
  deal: BuyerDeal;
  /** Undefined when there is no price to agree to. */
  quote?: Quote;
}

const deal = (token: string) => `/api/deals/${encodeURIComponent(token)}`;
/** Its address is the only way back to the deal. */
export const dealPath = (token: string) => `/deals/${encodeURIComponent(token)}`;

/** Nothing is stored for this. */
export const askPrice = (input: { domain: string; offerId: string; terms: DealTerms }) =>
  call<DealEstimate>("POST", "/api/deals/price", input);
export const openDeal = (input: { domain: string; offerId: string; terms: DealTerms; contact: string; name?: string; note?: string }) =>
  call<DealAnswer & { token: string }>("POST", "/api/deals", input);
export const readDeal = (token: string, signal?: AbortSignal) => call<DealAnswer>("GET", deal(token), undefined, signal);
export const changeDeal = (token: string, step: BuyerDealStep) => call<DealAnswer>("POST", deal(token), step);

export const listDeals = (domain: string, signal?: AbortSignal) => call<OwnerDeals>("GET", siteApi(domain, "/deals"), undefined, signal);
/** `seen` is `updatedAt` of the deal on the page, so a decision never counts for terms that the buyer changed meanwhile. */
export const decideDeal = (domain: string, id: string, step: OwnerDealStep, seen: string) =>
  call<{ deal: OwnerDeal }>("POST", siteApi(domain, `/deals/${encodeURIComponent(id)}`), { step, seen });
export const saveDealRule = (domain: string, rule: DealRule) => call<{ saved: true }>("PUT", siteApi(domain, "/deal-rules"), rule);
export const removeDealRule = (domain: string, offerId: string) =>
  call<{ removed: true }>("DELETE", siteApi(domain, "/deal-rules"), { offerId });
