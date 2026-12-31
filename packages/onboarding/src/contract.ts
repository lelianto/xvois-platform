/** Types that the site API, the agent API and the pages share. No code here, so browser files may import it. */
import type { Actor } from "@xvois/identity/contract";
import type { Offer } from "@xvois/compiler";
import type { ClaimInstructions, DomainVerificationMethod, OwnershipStatus } from "@xvois/trust";

export interface PageItem {
  url: string;
  title: string;
  /** The start of the text, at most 300 characters. */
  excerpt: string;
  /** Names this exact content. An approval must send it back, so nobody approves a text they did not see. */
  fingerprint: string;
  approved: boolean;
}

export interface OfferItem {
  id: string;
  comparison?: ComparisonPack;
  comparisonEligible?: true;
  title: string;
  /** For example `USD 19.00 per month`. */
  price: string;
  /** What the website says about tax. */
  tax: "included" | "excluded" | "unknown";
  taxRatePercent?: number;
  currency?: string;
  /** Fees with details that the owner may need to confirm. */
  fees?: Array<{ kind: string; label: string; paidBy: "seller" | "buyer" | "unknown"; amountKnown: boolean }>;
  sourceUrl: string;
  /** The text on the page that the price was read from. */
  quote: string;
  /** What the website says is in it, in full. Left out when that is no more than the title. */
  description?: string;
  /** True while the price is approved and this description is not, so buyers see the price without it. */
  descriptionWaits?: true;
  /** Names the price and the description together. */
  fingerprint: string;
  /** False when the price depends on something and cannot be approved as one number. */
  approvable: boolean;
  /** The website shows this price only for who pays a year in advance, so there is no monthly price to approve. */
  yearOnly?: true;
  approved: boolean;
}

/** Something the owner adds because the website does not say it. Agents always name the owner as the source. */
export type OwnerStatement =
  | { kind: "fact"; text: string }
  | { kind: "tax"; offerId: string; included: boolean; ratePercent?: number }
  /** An amount for one unit, in the smallest unit of the offer's currency. */
  | { kind: "fee"; offerId: string; feeKind: string; paidBy: "seller" | "buyer"; amount?: number }
  | { kind: "price"; title: string; amount: number; currency: string; period: "once" | "month" | "year" }
  /** Where a buyer goes on: `https:` or `mailto:`. Without `offerId` it is for every price that has none of its own. */
  | { kind: "link"; to: string; offerId?: string };

/** An address to buy that is already on the website. Only a proposal, until the owner saves it as a buy link. */
export interface FoundLink {
  to: string;
  /** The text of the link. Empty when it is only a picture. Untrusted, like all text of a website. */
  label: string;
  sourceUrl: string;
  /** Leads to another website than the seller's own, or to an email address at another domain. */
  elsewhere?: true;
}

interface PreviewPriceSource {
  sourceUrl: string;
  observedAt: string;
  plan?: string;
  quantity?: number;
  quantityLabel?: string;
}

/** Public observations shown in Preview, outside the catalog that an owner may approve. */
export type PreviewPriceEvidence = PreviewPriceSource &
  (
    | {
        status: "observed";
        plan: string;
        price: { amount: number; currency: string };
        billingUnit: "per_month";
        evidence: string;
        terms?: string;
      }
    | { status: "review"; reason: "annual_billing" | "price_unavailable" | "browser_unconfirmed"; evidence?: string }
  );

/** What a buyer sees of a website that has not joined. Read from its public pages, and approved by nobody. */
export interface Glance {
  host: string;
  /** The home page. */
  url: string;
  name: string;
  readAt: string;
  /** Three at most, or ten with `observed`. */
  offers: Array<
    Pick<OfferItem, "title" | "price" | "sourceUrl"> & {
      /** Present only for a structured offer read from the public page. */
      observed?: Pick<Offer, "description" | "price" | "availability" | "terms">;
    }
  >;
  /** Only with `observed`: the text around the amounts of its pages, also where no offer was understood. */
  passages?: Array<{ url: string; text: string }>;
}

export interface Preview {
  /** The owner asked to start with an empty draft. */
  manual?: true;
  id: string;
  domain: string;
  host: string;
  name: string;
  pages: Array<Omit<PageItem, "approved">>;
  offers: Array<Omit<OfferItem, "approved">>;
  pricingEvidence?: PreviewPriceEvidence[];
  /** Pages that could not be read, with a reason for people. */
  skipped: Array<{ url: string; reason: string }>;
  expiresAt: string;
}

/**
 * `unverified`: the domain is not proven. `draft`: proven, but nothing is approved or it was never put live.
 * `live` and `paused` are chosen by the owner. `held`: the proof lapsed, or XVOIS stopped or is checking the site.
 */
export type SiteState = "unverified" | "draft" | "live" | "paused" | "held";

/** What an owner approves apart: prices with taxes and buy links, or pages with facts. */
export type ContentPart = "prices" | "pages";

export interface SiteSummary {
  domain: string;
  host: string;
  name: string;
  state: SiteState;
  /** One sentence for the owner when something needs attention. */
  notice?: string;
  /** The owner answers the notice by checking this part of the content and approving it. */
  noticeAction?: ContentPart;
  updatedAt: string;
}

export interface SiteDetails extends SiteSummary {
  claim: ClaimInstructions;
  ownership?: { status: OwnershipStatus; method: DomainVerificationMethod; verifiedAt: string };
  pages: PageItem[];
  offers: OfferItem[];
  statements: OwnerStatement[];
  /** Best first. Left out when the website has none. */
  foundLinks?: FoundLink[];
  /** True until a website started as a manual draft has been read successfully. */
  manual?: true;
  /** When the website was last read, or when the manual draft started. */
  readAt: string;
  /** False when the owner updates the website data by hand. The proof of the domain is checked each day either way. */
  automaticUpdates: boolean;
  /** True when the owner delegates quote key hosting to XVOIS. */
  hostedQuoteKey?: true;
  /** Until then the approvals hold, as long as the website stays the same. */
  approvedUntil?: string;
  /** The owner approved something before, also when nothing of it holds any more. Then each text needs a new choice. */
  approvedBefore?: true;
  /** How many things in each part wait for the owner. */
  toCheck: Record<ContentPart, number>;
  /** Addresses that work while the site is live. */
  links: { page: string; a2a: string; card: string; keys: string };
}

export interface Answer {
  answered: boolean;
  text: string;
  sources: string[];
  offerIds?: string[];
  buyUrl?: string;
}

/** `page`: the pages of XVOIS. `agent`: any other program that asks. */
export type ResultSource = "page" | "agent";

export interface ResultCounts {
  questions: number;
  /** Part of `questions`: the agent found no clear answer. */
  unanswered: number;
  quotes: number;
  /** Answers with prices or a quote that said where to buy. */
  linksGiven: number;
  /** Told by the browser, so it is an estimate. What people do in other agents cannot be seen. */
  clicks: number;
}

export interface SiteResults extends Record<ResultSource, ResultCounts> {
  days: number;
  since: string;
  checkout?: {
    status: "connected" | "sandbox" | "setup_required";
    verifiedOrders: number;
  };
}

export interface ApprovalInput {
  hostedQuoteKey?: boolean;
  /** Only this part is approved, and the other one stays exactly as it is. Without it, this is the whole approval. */
  part?: ContentPart;
  pages: Array<{ url: string; fingerprint: string }>;
  offers: Array<{ id: string; fingerprint: string; comparison?: ComparisonPack | null }>;
  statements: OwnerStatement[];
}

/** Seller-approved capacity for the email comparison pilot. */
export interface ComparisonPack {
  emailsPerPack: number;
  maxPacks: number;
}

export type DealPayment = "monthly" | "yearly";

/** What a buyer asks for, and what decides the price. */
export interface DealTerms {
  quantity: number;
  /** `yearly` is a year in advance. Only for a price per month. */
  payment: DealPayment;
}

/** What the agent may give for one price without asking the owner. All discounts are in hundredths of a percent. */
export interface DealRule {
  offerId: string;
  /** What one of it is, for example `user`. The website only says a price per month. */
  unit: string;
  /** From the smallest quantity up. */
  volume: Array<{ from: number; discountBps: number }>;
  yearlyBps?: number;
  /** The most that all discounts together can give. */
  maxDiscountBps: number;
  /** A larger quantity goes to the owner. */
  maxQuantity: number;
}

/** Other terms with a better price. */
export interface BetterTerms extends DealTerms {
  discountBps: number;
  reachesTarget: boolean;
}

export interface DealMoney {
  amount: number;
  currency: string;
}

export interface DealPrice extends DealTerms {
  discountBps: number;
  /** Before the discount, without tax and fees. */
  list: DealMoney;
  /** What the buyer pays for the period: a month, or a year in advance. */
  total: DealMoney;
  /** After the discount, for one unit and one month or purchase, without tax and fees. */
  perUnit: DealMoney;
  /** Why the total can still change. Empty when it is firm. */
  open: string[];
}

/** An answer to "how much would it be?". Nothing is stored for it. */
export interface DealEstimate {
  offerId: string;
  title: string;
  unit: string;
  monthly: boolean;
  /** Undefined when only the owner can answer. */
  price?: DealPrice;
  better: Array<BetterTerms & { price: DealPrice }>;
}

/** A price that buyers can ask a deal for. */
export interface DealOffer {
  offerId: string;
  title: string;
  unit: string;
  monthly: boolean;
  yearly: boolean;
  maxQuantity: number;
}

export type DealStatus = "offered" | "asked" | "accepted" | "won" | "lost";

export interface DealEvent {
  at: string;
  by: "buyer" | "agent" | "owner";
  what: "offered" | "asked" | "kept" | "accepted" | "payLink" | "won" | "lost";
  total?: DealMoney;
}

interface DealBase {
  domain: string;
  seller: string;
  offerId: string;
  title: string;
  unit: string;
  monthly: boolean;
  status: DealStatus;
  price: DealPrice;
  /** `owner` when a person decided this price. With `nobody`, the price is a starting point and nobody can agree to it yet. */
  decidedBy: "rules" | "owner" | "nobody";
  /** The price for one unit that the buyer asked the owner for. */
  target?: DealMoney;
  createdAt: string;
  updatedAt: string;
  validUntil: string;
  /** The time ran out, or the price on the website is not the same any more. Nobody can agree to it now. */
  ended?: "expired" | "changed";
  /** Where the buyer pays an agreed deal, at the seller. The owner typed it, and XVOIS does not know which total it asks for. */
  payLink?: string;
  history: DealEvent[];
}

/** For the person with the secret address. */
export interface BuyerDeal extends DealBase {
  better: Array<BetterTerms & { price: DealPrice }>;
  yearly: boolean;
  /** Up to here the agent answers alone. 0 when the terms cannot be changed any more. */
  maxQuantity: number;
  /** How often the buyer can still ask the owner. */
  asksLeft: number;
}

/** For the owner. It never holds the secret of the buyer. */
export interface OwnerDeal extends DealBase {
  id: string;
  buyer: { contact: string; name?: string; note?: string };
  reason?: string;
}

export interface OwnerDeals {
  deals: OwnerDeal[];
  rules: DealRule[];
  /** Ids of prices that changed after their rule was saved. That rule does nothing until the owner saves it again. */
  stopped: string[];
  /** Approved prices that can have a rule. */
  offers: Array<{ offerId: string; title: string; monthly: boolean; price: DealMoney }>;
}

export type BuyerDealStep =
  | { do: "terms"; terms: DealTerms }
  /** `target` is the price for one unit. */
  | { do: "ask"; target: number }
  /** `total` is what the buyer saw. */
  | { do: "accept"; total: number };

export type OwnerDealStep =
  | { do: "offer"; discountBps: number }
  | { do: "keep" }
  /** Only for a price that the buyer agreed to. A new link replaces the one before. */
  | { do: "payLink"; url: string }
  | { do: "won" }
  | { do: "lost"; reason?: string };

/** `problem` is a code of `domain-proof.ts`. */
export type ProofLook = { site: SiteDetails } | { problem: string };

/**
 * Every method checks `authorize(actor, …)` and that the site belongs to `actor.accountId`. A site of someone else
 * gives `NOT_FOUND`, the same as a site that does not exist.
 */
export interface SiteService {
  /** Reads a public website, or starts a preview without reading. `client` is what the limits count by. */
  preview(input: { url: string; client: string; manual?: true }): Promise<Preview>;
  getPreview(id: string): Promise<Preview>;
  askPreview(id: string, question: string): Promise<Answer>;

  create(actor: Actor, previewId: string): Promise<SiteDetails>;
  list(actor: Actor): Promise<SiteSummary[]>;
  get(actor: Actor, domain: string): Promise<SiteDetails>;
  /** Throws `DOMAIN_VERIFICATION_FAILED` with `details.problem`. */
  verify(actor: Actor, domain: string, method: DomainVerificationMethod): Promise<SiteDetails>;
  /**
   * For a page that waits until the proof is in place. Verifies the domain and gives the site as soon as it is, and otherwise
   * tells what is missing. A look that finds nothing changes nothing and is not in the log of the account.
   */
  look(actor: Actor, domain: string, method: DomainVerificationMethod): Promise<ProofLook>;
  /** Replaces all approvals. Throws `CONFLICT` when a fingerprint is not the current one. */
  approve(actor: Actor, domain: string, input: ApprovalInput): Promise<SiteDetails>;
  /** Asks the agent as it would answer with the current approvals, also before it is live. */
  ask(actor: Actor, domain: string, question: string): Promise<Answer>;
  /** Puts the agent live, or live again after a pause. Checks the domain first. */
  publish(actor: Actor, domain: string): Promise<SiteDetails>;
  pause(actor: Actor, domain: string): Promise<SiteDetails>;
  /** Reads the website again. Changed content loses its approval. */
  refresh(actor: Actor, domain: string): Promise<SiteDetails>;
  /** Lets XVOIS read the website each day, or leaves that to the owner. Only for a person. */
  setAutomaticUpdates(actor: Actor, domain: string, on: boolean): Promise<SiteDetails>;
  /** What the live agent did in the last 30 days. Only for a person. Trying the agent as its owner does not count. */
  results(actor: Actor, domain: string): Promise<SiteResults>;
  remove(actor: Actor, domain: string): Promise<void>;
}
