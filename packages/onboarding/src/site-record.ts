import { createHash } from "node:crypto";
import { isDirectlyPriced, type Offer, PAID_BY_YEAR } from "@xvois/compiler";
import { describeOffer } from "@xvois/runtime";
import {
  canonicalStringify,
  checkApprovalScope,
  offerFingerprint,
  PROOF_GRACE_HOURS,
  sitePageFingerprint,
  verifyOfferApproval,
  verifyPageApproval,
  type OfferApprovalEntry,
  type OwnerApproval,
  type Ownership,
  type PageApprovalEntry,
  type SitePage,
} from "@xvois/trust";
import type { BuyLinks } from "./buy-links.js";
import type { SiteContent } from "./content-store.js";
import type { ComparisonPack, ContentPart, OfferItem, OwnerStatement, PageItem, SiteState, SiteSummary } from "./contract.js";
import { DAY_MS } from "./limits.js";
import { isLookalikeDomain } from "./names.js";
import { hasContent, type ApprovedSite } from "./site-answer.js";
import { applyStatements } from "./statements.js";

export const SITES = "sites";
export const HOLDS = "site_holds";
/** An approval holds while the website stays the same. A part that nobody could read for this long does not count. */
export const MAX_UNSEEN_DAYS = 7;
const WARN_BEFORE_DAYS = 30;
/** Before the agent stops using data that nobody updated. */
const WARN_UNSEEN_DAYS = 2;

/** The price and its description are approved apart, so a new text never takes a good price away. */
export type OfferApproval = OfferApprovalEntry & {
  /** Fingerprint of the approved description. Without it, buyers do not see the description. */
  description?: string;
  comparison?: ComparisonPack;
};

export type Approvals = {
  /** Of the ownership at that time. When the domain moves to another account, these end. */
  epoch: number;
  /** Identifies this period of owner-authorized hosting and rotates the key after opt-out. */
  hostedQuoteGrant?: string;
  approvedAt: string;
  /** Of the prices, and of the pages too while `pagesUntil` is not there. */
  expiresAt: string;
  /** Of the pages and facts, when they were approved at another time than the prices. */
  pagesUntil?: string;
  pages: PageApprovalEntry[];
  offers: OfferApproval[];
  statements: OwnerStatement[];
  /** Covers the exact texts of all facts together. */
  facts?: OwnerApproval;
  /** Covers all addresses to buy together, and which price each one is for. */
  links?: OwnerApproval;
};

export type SiteRecord = {
  accountId: string;
  domain: string;
  host: string;
  siteUrl: string;
  /** Shown to visitors. It changes only when the owner approves, never by a new reading alone. */
  name: string;
  lookalike: boolean;
  createdAt: string;
  updatedAt: string;
  /** What the owner chose. Whether the agent really runs also depends on the proof, the approvals and XVOIS. */
  wanted: "off" | "live" | "paused";
  contentId: string;
  readAt: string;
  /** The owner updates the website data by hand, so the daily job does not read the website. */
  updates?: "manual";
  /** Since when the website could not be read. */
  unread?: { since: string; reason: string };
  approvals?: Approvals;
  /** Approved parts that changed on the website and wait for the owner. */
  changed?: {
    at: string;
    count: number;
    /** How many of them are pages or facts. The others are prices or links. */
    pages?: number;
  };
  /** The one entry of this site in the queue of the daily job. */
  queueId: string;
  /** Events that the owner already got a mail about. */
  mailed: string[];
};

/** What an operator decided about a domain. It stays when the site is removed. */
export type Hold = { domain: string; action: "stop" | "allow"; reason: string; at: string };

export const siteKey = (accountId: string, domain: string): string => createHash("sha256").update(`${accountId}\n${domain}`).digest("hex");

const factsOf = (statements: readonly OwnerStatement[]) => statements.flatMap((item) => (item.kind === "fact" ? [item.text] : []));

const fingerprintOf = (value: unknown): string => createHash("sha256").update(canonicalStringify(value), "utf8").digest("hex");

export const factsFingerprint = (statements: readonly OwnerStatement[]): string => fingerprintOf(factsOf(statements));

export const linksFingerprint = (statements: readonly OwnerStatement[]): string =>
  fingerprintOf(statements.flatMap((item) => (item.kind === "link" ? [[item.offerId ?? null, item.to]] : [])));

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** What a description says beyond the title, or undefined. Offers without a text of their own repeat the title. */
export function descriptionOf({ title, description }: Offer): string | undefined {
  const text = oneLine(description);
  return text === "" || text === oneLine(title) ? undefined : text;
}

export const descriptionFingerprint = (offer: Offer): string => fingerprintOf(descriptionOf(offer) ?? "");

type Site = Pick<SiteRecord, "siteUrl" | "approvals">;

export const statedOffers = ({ siteUrl, approvals }: Site, offers: readonly Offer[]) =>
  applyStatements(offers, approvals?.statements ?? [], {
    siteUrl,
    at: approvals?.approvedAt ?? new Date(0).toISOString(),
    validUntil: approvals?.expiresAt ?? new Date(1).toISOString(),
  });

export interface ValidContent {
  pages: SitePage[];
  /** With the statements of the owner in them. */
  offers: Offer[];
  facts: string[];
  ownerNotes: Record<string, string>;
  buyLinks?: BuyLinks;
}

/** The parts whose approval matches the exact content, the domain and the time. */
export function validContent(site: Site, content: SiteContent, now: number): ValidContent {
  const { approvals, siteUrl } = site;
  if (!approvals) return { pages: [], offers: [], facts: [], ownerNotes: {} };
  const options = { siteUrl, now: new Date(now).toISOString() };
  const pageApprovals = new Map(approvals.pages.map(({ url, approval }) => [url, approval]));
  const offerApprovals = new Map(approvals.offers.map((item) => [item.offerId, item]));
  const { offers: stated, notes, links } = statedOffers(site, content.offers);
  const holds = (approval: OwnerApproval | undefined, fingerprint: string) =>
    approval?.capabilityFingerprint === fingerprint && checkApprovalScope(approval, options).length === 0;
  const offers = stated
    .filter(
      (offer) => Date.parse(offer.validUntil) > now && verifyOfferApproval(offer, offerApprovals.get(offer.id)?.approval, options).valid,
    )
    .map((offer) => {
      // The page itself may say until when a price holds, and then the approval does not make it longer.
      const until = [offer.validUntil, approvals.expiresAt].sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? offer.validUntil;
      // Our own note on a price that the owner gave needs no approval.
      const described = offer.source.adapter === "owner" || offerApprovals.get(offer.id)?.description === descriptionFingerprint(offer);
      return { ...offer, ...(described ? {} : { description: offer.title }), status: "owner_confirmed" as const, validUntil: until };
    });
  const buyLinks = holds(approvals.links, linksFingerprint(approvals.statements)) ? links : undefined;
  return {
    pages: content.pages.filter((page) => verifyPageApproval(page, pageApprovals.get(page.url), options).valid),
    offers,
    facts: holds(approvals.facts, factsFingerprint(approvals.statements)) ? factsOf(approvals.statements) : [],
    ownerNotes: notes,
    ...(buyLinks ? { buyLinks } : {}),
  };
}

/** Prices that buyers see without their description, because the owner did not approve this text. */
export function waitingDescriptions(site: Site, content: SiteContent, now: number): Set<string> {
  const read = new Map(content.offers.map((offer) => [offer.id, offer]));
  return new Set(
    validContent(site, content, now).offers.flatMap((offer) => {
      const found = read.get(offer.id);
      return found && descriptionOf(found) && !descriptionOf(offer) ? [offer.id] : [];
    }),
  );
}

/** An address of a price that is not shown is not shown either. */
const linksFor = ({ general, offers }: BuyLinks, shown: readonly Offer[]): BuyLinks => ({
  ...(general ? { general } : {}),
  offers: Object.fromEntries(shown.flatMap(({ id }) => (Object.hasOwn(offers, id) ? [[id, offers[id] as string]] : []))),
});

/** What the agent may say now: valid content that was also seen on the website not long ago. */
export function answerableContent(site: Site, content: SiteContent, now: number): ApprovedSite {
  const { pages, offers, facts, ownerNotes, buyLinks } = validContent(site, content, now);
  const seen = ({ observedAt }: { observedAt: string }) => now - Date.parse(observedAt) < MAX_UNSEEN_DAYS * DAY_MS;
  const answerable = offers.filter((offer) => offer.source.adapter === "owner" || seen(offer));
  const descriptions = new Map(content.offers.map((offer) => [offer.id, descriptionFingerprint(offer)]));
  const liveIds = new Set(answerable.map(({ id }) => id));
  const comparison = (site.approvals?.offers ?? []).flatMap(({ offerId, comparison, description }) =>
    comparison && description && liveIds.has(offerId) && descriptions.get(offerId) === description ? [[offerId, comparison] as const] : [],
  );
  return {
    pages: pages.filter(seen),
    offers: answerable,
    facts,
    ownerNotes,
    ...(comparison.length ? { comparison: Object.fromEntries(comparison) } : {}),
    ...(buyLinks ? { buyLinks: linksFor(buyLinks, answerable) } : {}),
  };
}

/** Takes away the approvals that do not fit the new content. They do not come back when the content does. */
export function keepMatching(
  approvals: Approvals,
  siteUrl: string,
  content: SiteContent,
): { approvals: Approvals; lost: number; lostPages: number } {
  const pages = new Map(content.pages.map((page) => [page.url, sitePageFingerprint(page)]));
  const stated = statedOffers({ siteUrl, approvals }, content.offers);
  const offers = new Map(stated.offers.map((offer) => [offer.id, offer]));
  const { facts, links, ...rest } = approvals;
  const host = new URL(siteUrl).hostname;
  const next: Approvals = {
    ...rest,
    pages: approvals.pages.filter(({ url, approval }) => pages.get(url) === approval.capabilityFingerprint),
    offers: approvals.offers.flatMap(({ description, comparison, ...entry }) => {
      const offer = offers.get(entry.offerId);
      if (!offer || offerFingerprint(offer) !== entry.approval.capabilityFingerprint) return [];
      return [description === descriptionFingerprint(offer) ? { ...entry, description, ...(comparison ? { comparison } : {}) } : entry];
    }),
    ...(facts?.domain === host ? { facts } : {}),
    ...(links?.domain === host ? { links } : {}),
  };
  const count = (item: Approvals) => item.pages.length + item.offers.length + (item.facts ? 1 : 0) + (item.links ? 1 : 0);
  // A price that is gone counts once, whatever happened to its description.
  const described = new Set(next.offers.filter(({ description }) => description).map(({ offerId }) => offerId));
  const kept = new Set(next.offers.map(({ offerId }) => offerId));
  const texts = approvals.offers.filter(({ offerId, description }) => description && kept.has(offerId) && !described.has(offerId));
  const known = (item: Approvals) => item.pages.length + (item.facts ? 1 : 0);
  return { approvals: next, lost: count(approvals) - count(next) + texts.length, lostPages: known(approvals) - known(next) };
}

export type Proof = "none" | "moved" | "verified" | "missing" | "lapsed";

/** How far the domain is proven for this site. A file proves one host only, so the host counts too. */
export function proofOf(record: SiteRecord, ownership: Ownership | undefined): Proof {
  if (!ownership) return "none";
  if (ownership.accountId !== record.accountId) return "moved";
  return ownership.hosts.includes(record.host) ? ownership.status : "none";
}

export const needsReview = (record: Pick<SiteRecord, "domain" | "lookalike">): boolean =>
  record.lookalike || isLookalikeDomain(record.domain);

export interface Situation {
  record: SiteRecord;
  ownership: Ownership | undefined;
  hold: Hold | undefined;
}

export const isHeldByXvois = ({ record, hold }: Pick<Situation, "record" | "hold">): "stopped" | "review" | undefined => {
  if (hold?.action === "stop") return "stopped";
  return needsReview(record) && hold?.action !== "allow" ? "review" : undefined;
};

/** Checked on every request: the proof, the approvals of this ownership, the choice of the owner, and no stop by XVOIS. */
export function mayAnswer(situation: Situation): boolean {
  const { record, ownership } = situation;
  const proof = proofOf(record, ownership);
  return (
    record.wanted === "live" &&
    (proof === "verified" || proof === "missing") &&
    record.approvals?.epoch === ownership?.epoch &&
    isHeldByXvois(situation) === undefined
  );
}

/** Until when each part holds. A part in which nothing is approved has no end. */
export function endsOf(approvals: Approvals): Partial<Record<ContentPart, string>> {
  const { pages, offers, facts, links, expiresAt, pagesUntil = expiresAt } = approvals;
  return {
    ...(offers.length > 0 || links ? { prices: expiresAt } : {}),
    ...(pages.length > 0 || facts ? { pages: pagesUntil } : {}),
  };
}

/** The part that ends first. */
export function firstEnd(approvals: Approvals): { part: ContentPart; at: string } {
  const { prices, pages } = endsOf(approvals);
  if (pages && (!prices || Date.parse(pages) < Date.parse(prices))) return { part: "pages", at: pages };
  return { part: "prices", at: prices ?? approvals.expiresAt };
}

/** Puts one newly approved part next to the other one, which stays as it was. */
export function withPart(current: Approvals | undefined, made: Approvals, part: ContentPart | undefined): Approvals {
  if (!part || !current || current.epoch !== made.epoch) return made;
  const isFact = ({ kind }: OwnerStatement) => kind === "fact";
  if (part === "pages") {
    const { facts: _facts, ...kept } = current;
    return {
      ...kept,
      pages: made.pages,
      statements: [...current.statements.filter((item) => !isFact(item)), ...made.statements],
      pagesUntil: made.expiresAt,
      ...(made.facts ? { facts: made.facts } : {}),
    };
  }
  return {
    ...made,
    pages: current.pages,
    statements: [...made.statements, ...current.statements.filter(isFact)],
    pagesUntil: current.pagesUntil ?? current.expiresAt,
    ...(current.facts ? { facts: current.facts } : {}),
  };
}

/** What is left to look at after the owner approved one part, or everything. */
export function changedAfter(changed: SiteRecord["changed"], part: ContentPart | undefined): SiteRecord["changed"] {
  if (!changed || !part) return undefined;
  const pages = changed.pages ?? 0;
  const count = part === "prices" ? pages : changed.count - pages;
  return count > 0 ? { at: changed.at, count, ...(part === "prices" ? { pages } : {}) } : undefined;
}

const day = (iso: string) => iso.slice(0, 10);

type SiteNotice = Pick<SiteSummary, "notice" | "noticeAction">;

/** The state for the owner, and one sentence when something needs attention. */
export function describeSite(situation: Situation, content: SiteContent, now: number): { state: SiteState } & SiteNotice {
  const { record, ownership } = situation;
  const { approvals } = record;
  const proof = proofOf(record, ownership);
  const held = isHeldByXvois(situation);
  if (held === "stopped") {
    return { state: "held", notice: "XVOIS stopped this agent. Contact XVOIS to have it checked again." };
  }
  if (proof === "moved") return { state: "unverified", notice: "Another account proved this domain, so this site does not answer." };
  const review = "This name has letters that can look like another name, so a person at XVOIS checks it before it can go live.";
  if (proof === "none") return { state: "unverified", ...(held ? { notice: review } : {}) };
  if (proof === "lapsed") {
    return { state: "held", notice: "The proof of this domain is gone, so the agent is off. Prove the domain again." };
  }
  if (held) return { state: "held", notice: review };

  const current = approvals?.epoch === ownership?.epoch;
  const answerable = answerableContent(current ? record : { ...record, approvals: undefined }, content, now);
  const works = hasContent(answerable);
  const state: SiteState = record.wanted === "off" || !works ? "draft" : record.wanted;
  const notice = noticeOf(situation, content, now, works);
  return { state: record.wanted === "paused" ? "paused" : state, ...notice };
}

/** Only for an owner who updates by hand. A website that XVOIS cannot read has a notice of its own. */
export function staleNotice({ readAt, updates, approvals }: SiteRecord, now: number): string | undefined {
  if (updates !== "manual" || !approvals || approvals.pages.length + approvals.offers.length === 0) return undefined;
  const end = Date.parse(readAt) + MAX_UNSEEN_DAYS * DAY_MS;
  if (now >= end) {
    return `The website was last read on ${day(readAt)}, so your agent does not use its prices and pages any more. Update the website data to bring them back.`;
  }
  if (end - now > WARN_UNSEEN_DAYS * DAY_MS) return undefined;
  return `Automatic updates are off. Update the website data before ${day(new Date(end).toISOString())}, or your agent stops using its prices and pages.`;
}

function noticeOf({ record, ownership }: Situation, content: SiteContent, now: number, works: boolean): SiteNotice {
  const { approvals, changed, unread } = record;
  const approve = (notice: string, part: ContentPart = "prices"): SiteNotice => ({ notice, noticeAction: part });
  const end = approvals && firstEnd(approvals);
  const mixed = approvals?.pagesUntil !== undefined;
  const PART = { prices: "prices", pages: "pages and facts" };
  if (ownership?.missingSince) {
    const end = new Date(Date.parse(ownership.missingSince) + PROOF_GRACE_HOURS * 3_600_000).toISOString();
    return {
      notice: `The proof of this domain is gone. Quotes have stopped, and the agent stops on ${day(end)}. Put the line, record or file back.`,
    };
  }
  if (approvals && ownership && approvals.epoch !== ownership.epoch) {
    return approve("The domain was with another account in between. Check the content and approve it again.");
  }
  if (end && Date.parse(end.at) <= now) {
    return approve(`The approvals${mixed ? ` of your ${PART[end.part]}` : ""} ran out. Check the content and approve it again.`, end.part);
  }
  if (changed) {
    const items = changed.count === 1 ? "1 approved part" : `${changed.count} approved parts`;
    return approve(
      `${items} changed on the website and ${changed.count === 1 ? "is" : "are"} not used any more. Check and approve again.`,
      changed.count > (changed.pages ?? 0) ? "prices" : "pages",
    );
  }
  const conflict = approvals && statedOffers(record, content.offers).conflicts[0];
  if (conflict) return approve(`One of your statements does not count. ${conflict.reason}`);
  if (unread) {
    const off = works ? "" : " What was read before is too old, so the agent does not use it.";
    return { notice: `The website could not be read since ${day(unread.since)}. ${unread.reason}${off}` };
  }
  const stale = staleNotice(record, now);
  if (stale) return { notice: stale };
  const waiting = waitingDescriptions(record, content, now).size;
  if (waiting > 0) {
    return approve(`Buyers do not see the description of ${waiting === 1 ? "1 price" : `${waiting} prices`}. Check the text and save.`);
  }
  if (end && Date.parse(end.at) - now < WARN_BEFORE_DAYS * DAY_MS) {
    return approve(
      `The approvals${mixed ? ` of your ${PART[end.part]}` : ""} hold until ${day(end.at)}. Check the content and approve it again before that.`,
      end.part,
    );
  }
  return {};
}

const EXCERPT_LENGTH = 300;

export function pageItem(page: SitePage): Omit<PageItem, "approved"> {
  const text = page.text
    .replace(/^#(?: |$)/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  return {
    url: page.url,
    title: page.title || page.url,
    excerpt: text.length > EXCERPT_LENGTH ? `${text.slice(0, EXCERPT_LENGTH - 1).trimEnd()}…` : text,
    fingerprint: sitePageFingerprint(page),
  };
}

/** The words around the price, or an honest note when the price is only in the data behind the page. */
function quoteOf(offer: Offer, pages: readonly SitePage[]): string {
  const lines = pages.find(({ url }) => url === offer.source.url)?.text.split("\n") ?? [];
  const money = offer.price.amount ?? offer.price.minAmount;
  const digits = money ? String(money.amount) : "";
  const title = offer.title.toLowerCase();
  const numbers = (text: string) => text.replace(/\D/g, "");
  const priced = (text: string) =>
    digits !== "" && (numbers(text).includes(digits) || numbers(text).includes(digits.replace(/0+$/, "") || "0"));
  for (const [index, line] of lines.entries()) {
    if (!line.toLowerCase().includes(title)) continue;
    const near = lines
      .slice(index, index + 6)
      .join(" ")
      .replace(/(?:^| )#(?= |$)/g, "")
      .trim();
    if (!digits || priced(near)) return near.slice(0, EXCERPT_LENGTH);
  }
  return `${offer.title}. The price is in the data of this page, not in its visible text.`.slice(0, EXCERPT_LENGTH);
}

/** Names the price and the description together, so nobody approves a text they did not see. */
export const offerItemFingerprint = (offer: Offer): string => fingerprintOf([offerFingerprint(offer), descriptionFingerprint(offer)]);

export function offerItem(offer: Offer, pages: readonly SitePage[]): Omit<OfferItem, "approved"> {
  // Tax has its own field, so it is left out of the price.
  const description = descriptionOf(offer);
  const plain: Offer = { ...offer, title: "", price: { ...offer.price, tax: { treatment: "included" } } };
  return {
    id: offer.id,
    ...(description && ["once", "per_month"].includes(offer.price.billingUnit) ? { comparisonEligible: true as const } : {}),
    title: offer.title,
    price: describeOffer(plain).replace(/^: /, ""),
    tax: offer.price.tax.treatment,
    ...(offer.price.tax.ratePercent !== undefined ? { taxRatePercent: offer.price.tax.ratePercent } : {}),
    ...(offer.price.amount ? { currency: offer.price.amount.currency } : {}),
    ...(offer.price.fees.length > 0
      ? {
          fees: offer.price.fees.map(({ kind, label, paidBy, amount, ratePercent }) => ({
            kind,
            label,
            paidBy,
            amountKnown: amount !== undefined || ratePercent !== undefined,
          })),
        }
      : {}),
    sourceUrl: offer.source.url,
    quote: quoteOf(offer, pages),
    ...(description ? { description } : {}),
    fingerprint: offerItemFingerprint(offer),
    approvable: isDirectlyPriced(offer),
    ...(offer.terms.notes?.includes(PAID_BY_YEAR) ? { yearOnly: true as const } : {}),
  };
}
