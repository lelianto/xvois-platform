import { createHash, timingSafeEqual } from "node:crypto";
import { isDirectlyPriced, type Offer } from "@xvois/compiler";
import { type Actor, type AuditLog, authorize, type Mailer } from "@xvois/identity";
import { XvoisError } from "@xvois/shared";
import type { Store } from "@xvois/store";
import { offerFingerprint, priceOffer, type Quote } from "@xvois/trust";
import { z } from "zod";
import { readBuyLink } from "./buy-links.js";
import type {
  BuyerDeal,
  BuyerDealStep,
  DealEstimate,
  DealEvent,
  DealMoney,
  DealOffer,
  DealPrice,
  DealRule,
  DealStatus,
  DealTerms,
  OwnerDeal,
  OwnerDeals,
  OwnerDealStep,
} from "./contract.js";
import { betterTerms, dealRuleSchema, dealTermsSchema, discountFor, isWithinRule } from "./deal-rules.js";
import { clientKey, countUse, DAY_MS, randomId, timedId } from "./limits.js";
import type { LiveSite, LiveSites } from "./live-sites.js";
import { readDomain } from "./names.js";
import { siteKey, SITES, type SiteRecord } from "./site-record.js";
import { typed } from "./statements.js";

export const DEALS = "deals";
export const DEAL_RULES = "deal_rules";
export const DEALS_KEPT_MS = 90 * DAY_MS;
const HOUR_MS = 3_600_000;
const VALID_MS = 7 * DAY_MS;
const MONTHS = 12;
const MAX_ASKS = 3;
const MAX_RULES = 100;
const MAX_EVENTS = 50;
/** Deals in one answer to the owner. Those that wait for the owner always come along. */
const SHOWN = 200;
const MAX_TRIES = 4;

/** The price as the owner saw it is a part of the rule, so a new price needs a new decision. */
type StoredRules = { rules: Array<{ rule: DealRule; fingerprint: string }> };

type StoredDeal = {
  siteId: string;
  domain: string;
  seller: string;
  secretHash: string;
  /** Goes up with each change, so two changes at once never overwrite each other. */
  version: number;
  offerId: string;
  fingerprint: string;
  title: string;
  unit: string;
  monthly: boolean;
  status: DealStatus;
  price: DealPrice;
  decidedBy: "rules" | "owner" | "nobody";
  target?: DealMoney;
  asks: number;
  buyer: OwnerDeal["buyer"];
  reason?: string;
  createdAt: string;
  updatedAt: string;
  validUntil: string;
  history: DealEvent[];
  /** The signed price that the buyer agreed to. */
  quote?: Quote;
  payLink?: string;
};

const isEmail = (text: string) => z.email().max(254).safeParse(text).success;
const isPhone = (text: string) => /^\+?[\d ()-]{8,24}$/.test(text) && /^\d{8,15}$/.test(text.replace(/\D/g, ""));

const amount = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const dealRequestSchema = z.strictObject({
  offerId: z.string().min(1).max(64),
  terms: dealTermsSchema,
  contact: typed(254).refine((text) => isEmail(text) || isPhone(text), "Enter an email address or a phone number."),
  name: typed(80).optional(),
  note: typed(1_000).optional(),
});
export const dealEstimateSchema = z.strictObject({
  domain: z.string().min(1).max(300),
  offerId: z.string().min(1).max(64),
  terms: dealTermsSchema,
  target: amount.optional(),
});
export const buyerDealStepSchema = z.discriminatedUnion("do", [
  z.strictObject({ do: z.literal("terms"), terms: dealTermsSchema }),
  z.strictObject({ do: z.literal("ask"), target: amount }),
  z.strictObject({ do: z.literal("accept"), total: amount }),
]) satisfies z.ZodType<BuyerDealStep, unknown>;
export const ownerDealStepSchema = z.discriminatedUnion("do", [
  z.strictObject({ do: z.literal("offer"), discountBps: z.number().int().min(0).max(9_000) }),
  z.strictObject({ do: z.literal("keep") }),
  z.strictObject({ do: z.literal("payLink"), url: z.string().max(2_000) }),
  z.strictObject({ do: z.literal("won") }),
  z.strictObject({ do: z.literal("lost"), reason: typed(200).optional() }),
]) satisfies z.ZodType<OwnerDealStep, unknown>;

function read<T>(schema: z.ZodType<T, unknown>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new XvoisError("VALIDATION_FAILED", parsed.error.issues[0]?.message ?? "This request is not complete.");
  return parsed.data;
}

const noDeal = () => new XvoisError("NOT_FOUND", "There is no deal at this address.");
const noOffer = () => new XvoisError("NOT_FOUND", "This seller has no price here that you can ask a deal for.");
const conflict = (message: string) => new XvoisError("CONFLICT", message);
const hashOf = (secret: string) => createHash("sha256").update(secret).digest("hex");

export interface DealsOptions {
  store: Store;
  live: LiveSites;
  audit: AuditLog;
  mailer: Mailer;
  contactOf: (accountId: string) => Promise<string | undefined>;
  /** Without a slash at the end. */
  publicUrl: string;
  /**
   * Signs in the name of the seller. `OFFER_INVALID` and `OFFER_STALE` say that the website does not show this price now: then
   * the buyer sees the deal without a signature and cannot agree to it.
   */
  sign: (site: LiveSite, draft: Omit<Quote, "signature">) => Promise<Quote>;
  allowLoopback?: boolean;
  now?: () => number;
  onError?: (error: unknown) => void;
}

export interface BuyerView {
  deal: BuyerDeal;
  /** Signed. Undefined when there is no price to agree to. */
  quote?: Quote;
}

export interface Deals {
  /** Prices that buyers can ask a deal for. Empty when the seller has no rules. */
  offers(domain: string): Promise<DealOffer[]>;
  /** Stores nothing. */
  estimate(input: { domain: string; offerId: string; terms: DealTerms; target?: number }): Promise<DealEstimate>;
  /** `token` is the only way back to the deal, and is not stored. */
  open(input: {
    domain: string;
    offerId: string;
    terms: DealTerms;
    contact: string;
    name?: string;
    note?: string;
    client: string;
  }): Promise<BuyerView & { token: string }>;
  read(token: string): Promise<BuyerView>;
  change(token: string, step: BuyerDealStep): Promise<BuyerView>;
  list(actor: Actor, domain: string): Promise<OwnerDeals>;
  /** Checks the shape of `rule` itself and says what is wrong with it. */
  saveRule(actor: Actor, domain: string, rule: unknown): Promise<void>;
  removeRule(actor: Actor, domain: string, offerId: string): Promise<void>;
  /** `seen` is `updatedAt` of the deal that the owner looked at. */
  decide(actor: Actor, domain: string, id: string, step: OwnerDealStep, seen?: string): Promise<OwnerDeal>;
}

/** Removes the deals of a site, a few at a time because there can be thousands. */
export async function removeDeals(store: Store, siteId: string): Promise<void> {
  for (;;) {
    const found = await store.list(DEALS, { where: { field: "siteId", value: siteId }, limit: 200 });
    if (found.length === 0) return;
    await store.transaction(async (tx) => {
      for (const { id } of found) tx.delete(DEALS, id);
    });
  }
}

export function createDeals(options: DealsOptions): Deals {
  const { store, live, audit, mailer, sign, publicUrl, allowLoopback = false } = options;
  const now = options.now ?? Date.now;
  const onError = options.onError ?? ((error: unknown) => console.error("a mail about a deal was not sent", error));
  const iso = (at = now()) => new Date(at).toISOString();

  const isMonthly = (offer: Offer) => offer.price.billingUnit === "per_month";
  const pricedOffers = (site: LiveSite) =>
    site.approved().offers.filter((offer) => isDirectlyPriced(offer) && (offer.price.amount?.amount ?? 0) > 0);

  /** The site as a seller. While the proof of the domain is gone, nothing is promised in its name. */
  async function sellerOf(domain: string): Promise<LiveSite | undefined> {
    const site = await live.find(domain);
    return site?.mayQuote ? site : undefined;
  }

  const storedRules = async (siteId: string) => (await store.get<StoredRules>(DEAL_RULES, siteId))?.rules ?? [];

  /** The rules whose price is still the one that the owner saw. */
  async function rulesOf(site: LiveSite): Promise<Array<{ rule: DealRule; offer: Offer }>> {
    const offers = new Map(pricedOffers(site).map((offer) => [offer.id, offer]));
    return (await storedRules(site.id)).flatMap(({ rule, fingerprint }) => {
      const offer = offers.get(rule.offerId);
      return offer && offerFingerprint(offer) === fingerprint ? [{ rule, offer }] : [];
    });
  }

  function draftOf(site: LiveSite, offer: Offer, unit: string, terms: DealTerms, bps: number, by: "rules" | "owner", ttlSeconds?: number) {
    const yearly = terms.payment === "yearly";
    const percent = `${bps / 100}%`;
    return priceOffer({
      offer,
      // The price is for one month, so a year is twelve of them.
      request: { quantity: terms.quantity * (yearly ? MONTHS : 1) },
      siteUrl: site.siteUrl,
      approval: site.approvals.offers.find(({ offerId }) => offerId === offer.id)?.approval,
      now: iso(),
      ...(ttlSeconds ? { ttlSeconds } : {}),
      ...(bps > 0
        ? { discount: { bps, label: by === "owner" ? `Discount from the seller (${percent})` : `Discount for these terms (${percent})` } }
        : {}),
      conditions: [`For ${terms.quantity} × ${unit}${yearly ? ", paid a year in advance" : isMonthly(offer) ? ", paid every month" : ""}.`],
    });
  }

  function priceOf(site: LiveSite, offer: Offer, unit: string, { quantity, payment }: DealTerms, discountBps: number): DealPrice {
    const { totals, basisReasons } = draftOf(site, offer, unit, { quantity, payment }, discountBps, "rules");
    const one = offer.price.amount ?? totals.total;
    return {
      quantity,
      payment,
      discountBps,
      list: totals.subtotal,
      total: totals.total,
      perUnit: { ...one, amount: one.amount - Number((BigInt(one.amount) * BigInt(discountBps)) / 10_000n) },
      open: basisReasons,
    };
  }

  const betterOf = (site: LiveSite, { rule, offer }: { rule: DealRule; offer: Offer }, terms: DealTerms, target?: number) =>
    betterTerms(rule, terms, { list: offer.price.amount?.amount ?? 0, ...(target ? { target } : {}) }).map((better) => ({
      ...better,
      price: priceOf(site, offer, rule.unit, better, better.discountBps),
    }));

  function checkTerms(rule: DealRule, { payment }: DealTerms): void {
    if (payment === "yearly" && rule.yearlyBps === undefined) {
      throw new XvoisError("VALIDATION_FAILED", "This seller does not offer payment for a year here.");
    }
  }

  async function ruleFor(domain: string, offerId: string) {
    const site = await sellerOf(domain);
    const found = site && (await rulesOf(site)).find(({ rule }) => rule.offerId === offerId);
    if (!site || !found) throw noOffer();
    return { site, ...found };
  }

  /** What the rules say about these terms. Above their limit the owner has to answer. */
  function answer(site: LiveSite, rule: DealRule, offer: Offer, terms: DealTerms) {
    checkTerms(rule, terms);
    const alone = isWithinRule(rule, terms);
    const price = priceOf(site, offer, rule.unit, terms, alone ? discountFor(rule, terms) : 0);
    return {
      price,
      status: alone ? ("offered" as const) : ("asked" as const),
      decidedBy: alone ? ("rules" as const) : ("nobody" as const),
      fingerprint: offerFingerprint(offer),
      unit: rule.unit,
      validUntil: iso(now() + VALID_MS),
      event: { at: iso(), by: alone ? "agent" : "buyer", what: alone ? "offered" : "asked", total: price.total } satisfies DealEvent,
    };
  }

  const isOpen = ({ status }: StoredDeal) => status === "offered" || status === "asked";

  /** Nobody is sent to pay in the name of a domain that may have another owner by now. */
  const stillSeller = async (deal: StoredDeal) => (await sellerOf(deal.domain))?.id === deal.siteId;

  /** The seller and the price behind an open deal, as they are now. */
  async function currentOf(deal: StoredDeal): Promise<{ site: LiveSite; offer: Offer } | undefined> {
    const site = await sellerOf(deal.domain);
    if (site?.id !== deal.siteId) return undefined;
    const offer = pricedOffers(site).find(({ id }) => id === deal.offerId);
    return offer && { site, offer };
  }

  function endOf(deal: StoredDeal, offer: Offer | undefined): "expired" | "changed" | undefined {
    if (!isOpen(deal)) return undefined;
    if (!offer || offerFingerprint(offer) !== deal.fingerprint) return "changed";
    return now() >= Date.parse(deal.validUntil) ? "expired" : undefined;
  }

  const baseOf = (deal: StoredDeal, ended: "expired" | "changed" | undefined) => {
    const { domain, seller, offerId, title, unit, monthly, status, price, decidedBy, target, createdAt, updatedAt, validUntil, history } =
      deal;
    return {
      ...{ domain, seller, offerId, title, unit, monthly, status, price, decidedBy, createdAt, updatedAt, validUntil, history },
      ...(target ? { target } : {}),
      ...(ended ? { ended } : {}),
    };
  };

  async function buyerView(deal: StoredDeal): Promise<BuyerView> {
    const current = isOpen(deal) ? await currentOf(deal) : undefined;
    const payLink = deal.status === "accepted" && deal.payLink && (await stillSeller(deal)) ? deal.payLink : undefined;
    const ended = endOf(deal, current?.offer);
    const rule = current && (await rulesOf(current.site)).find((item) => item.rule.offerId === deal.offerId);
    const view: BuyerDeal = {
      ...baseOf(deal, ended),
      better: current && rule && !ended && deal.decidedBy === "rules" ? betterOf(current.site, rule, deal.price, deal.target?.amount) : [],
      yearly: rule?.rule.yearlyBps !== undefined,
      maxQuantity: rule?.rule.maxQuantity ?? 0,
      asksLeft: isOpen(deal) ? MAX_ASKS - deal.asks : 0,
      ...(payLink ? { payLink } : {}),
    };
    if (deal.quote) return { deal: view, quote: deal.quote };
    if (!current || ended || deal.decidedBy === "nobody") return { deal: view };
    try {
      return { deal: view, quote: await quoteOf(deal, current.site, current.offer) };
    } catch (error) {
      if (error instanceof XvoisError && (error.code === "OFFER_INVALID" || error.code === "OFFER_STALE")) return { deal: view };
      throw error;
    }
  }

  function quoteOf(deal: StoredDeal, site: LiveSite, offer: Offer): Promise<Quote> {
    // Short, and made again each time. The seven days are a promise of the deal, not of one signature.
    const seconds = Math.max(1, Math.floor((Date.parse(deal.validUntil) - now()) / 1_000));
    const draft = draftOf(
      site,
      offer,
      deal.unit,
      deal.price,
      deal.price.discountBps,
      deal.decidedBy === "owner" ? "owner" : "rules",
      Math.min(seconds, 3_600),
    );
    return sign(site, { ...draft, quoteId: `q_${randomId().slice(0, 32)}` });
  }

  const ownerView = (id: string, deal: StoredDeal, ended: "expired" | "changed" | undefined): OwnerDeal => ({
    id,
    ...baseOf(deal, ended),
    buyer: deal.buyer,
    ...(deal.payLink ? { payLink: deal.payLink } : {}),
    ...(deal.reason ? { reason: deal.reason } : {}),
  });

  /** Saves what `step` makes of the newest version. `step` runs again when somebody else was faster. */
  async function update(id: string, step: (deal: StoredDeal) => Promise<StoredDeal>): Promise<{ deal: StoredDeal; changed: boolean }> {
    for (let tries = 0; tries < MAX_TRIES; tries += 1) {
      const deal = await store.get<StoredDeal>(DEALS, id);
      if (!deal) throw noDeal();
      const made = await step(deal);
      if (made === deal) return { deal, changed: false };
      const next = { ...made, version: deal.version + 1, updatedAt: iso(), history: made.history.slice(-MAX_EVENTS) };
      const saved = await store.transaction(async (tx) => {
        if ((await tx.get<StoredDeal>(DEALS, id))?.version !== deal.version) return false;
        tx.set(DEALS, id, next);
        return true;
      });
      if (saved) return { deal: next, changed: true };
    }
    throw conflict("This deal is changing right now. Try again.");
  }

  /** Never holds words or the contact of the buyer, and never stops the deal itself. */
  async function tell(deal: StoredDeal, what: "asked" | "accepted"): Promise<void> {
    try {
      const site = await store.get<SiteRecord>(SITES, deal.siteId);
      const to = site && (await options.contactOf(site.accountId));
      if (!to) return;
      const message = "Enough mails for today.";
      // Counted apart, so many questions never hide that somebody agreed.
      await countUse(store, now(), [
        { key: `deal mail ${what} ${deal.siteId}`, max: 10, windowMs: DAY_MS, message },
        { key: `deal mail ${what}`, max: 40, windowMs: DAY_MS, message },
      ]);
      const asked = what === "asked";
      await mailer.send({
        to,
        subject: asked ? `A buyer on ${deal.domain} waits for your price` : `A buyer on ${deal.domain} agreed to a price`,
        text: `${
          asked
            ? `A buyer asks for a price for "${deal.title}" that your rules do not cover. Your agent did not promise it.`
            : `A buyer agreed to your price for "${deal.title}". Nothing is ordered or paid yet. Add a payment link for this deal, or contact the buyer.`
        }\n${publicUrl}/sites/${deal.domain}\n`,
      });
    } catch (error) {
      if (!(error instanceof XvoisError && error.code === "RATE_LIMITED")) onError(error);
    }
  }

  async function byToken(token: string): Promise<string> {
    const [id = "", secret = "", ...rest] = token.split(".");
    if (rest.length > 0 || !/^\d{13}-[0-9a-f]{48}$/.test(id) || !/^[0-9a-f]{48}$/.test(secret)) throw noDeal();
    const deal = await store.get<StoredDeal>(DEALS, id);
    if (!deal || !timingSafeEqual(Buffer.from(hashOf(secret)), Buffer.from(deal.secretHash))) throw noDeal();
    return id;
  }

  async function takeTerms(deal: StoredDeal, terms: DealTerms): Promise<StoredDeal> {
    const current = await currentOf(deal);
    const same = terms.quantity === deal.price.quantity && terms.payment === deal.price.payment;
    // The price that was promised for these terms stays, whatever the rules say by now. So does a question to the owner.
    if (same && !endOf(deal, current?.offer)) return deal;
    const { site, rule, offer } = await ruleFor(deal.domain, deal.offerId);
    if (site.id !== deal.siteId) throw noOffer();
    const { event, ...made } = answer(site, rule, offer, terms);
    const asks = deal.asks + (made.status === "asked" ? 1 : 0);
    if (asks > MAX_ASKS) throw tooManyAsks();
    const { target: _target, ...rest } = deal;
    return { ...rest, ...made, title: offer.title, asks, history: [...deal.history, event] };
  }

  const tooManyAsks = () => new XvoisError("RATE_LIMITED", `You can ask the seller ${MAX_ASKS} times for one deal.`);

  /** The record of a site in the account of this person. */
  async function ownSite(actor: Actor, input: string): Promise<{ siteId: string; domain: string; site?: LiveSite }> {
    const domain = readDomain(input, { allowLoopback })?.domain;
    authorize(actor, "sites.deals", { domain: domain ?? input, now: now() });
    const siteId = domain && siteKey(actor.accountId, domain);
    if (!siteId || !(await store.get<SiteRecord>(SITES, siteId))) {
      throw new XvoisError("NOT_FOUND", "There is no site with this domain in your account.");
    }
    const site = await live.find(domain);
    return { siteId, domain, ...(site?.id === siteId ? { site } : {}) };
  }

  const note = (actor: Actor, target: string, detail: string) =>
    audit.record({ actor, action: "sites.deals", target, result: "ok", detail });

  async function changeRules(siteId: string, change: (rules: StoredRules["rules"]) => StoredRules["rules"]): Promise<void> {
    await store.transaction(async (tx) => {
      const [site, stored] = await Promise.all([tx.get<SiteRecord>(SITES, siteId), tx.get<StoredRules>(DEAL_RULES, siteId)]);
      if (!site) return;
      tx.set(DEAL_RULES, siteId, { rules: change(stored?.rules ?? []) });
    });
  }

  return {
    async offers(domain) {
      const site = await sellerOf(domain);
      if (!site) return [];
      return (await rulesOf(site)).map(({ rule, offer }) => ({
        offerId: offer.id,
        title: offer.title,
        unit: rule.unit,
        monthly: isMonthly(offer),
        yearly: rule.yearlyBps !== undefined,
        maxQuantity: rule.maxQuantity,
      }));
    },

    async estimate(input) {
      const { domain, offerId, terms, target } = read(dealEstimateSchema, input);
      const { site, rule, offer } = await ruleFor(domain, offerId);
      const { price, decidedBy } = answer(site, rule, offer, terms);
      const alone = decidedBy === "rules";
      return {
        offerId,
        title: offer.title,
        unit: rule.unit,
        monthly: isMonthly(offer),
        price: alone ? price : undefined,
        better: alone ? betterOf(site, { rule, offer }, terms, target) : [],
      };
    },

    async open({ domain, client, ...input }) {
      const { offerId, terms, contact, name, note: words } = read(dealRequestSchema, input);
      const { site, rule, offer } = await ruleFor(domain, offerId);
      const { event, ...made } = answer(site, rule, offer, terms);
      await countUse(store, now(), [
        { key: `deal ${clientKey(client)}`, max: 5, windowMs: HOUR_MS, message: "You sent many requests. Try again later." },
        { key: `deal ${site.id}`, max: 50, windowMs: DAY_MS, message: "This seller got many requests today. Try again tomorrow." },
      ]);
      const id = timedId(now(), randomId());
      const secret = randomId();
      const deal: StoredDeal = {
        ...made,
        siteId: site.id,
        domain: site.domain,
        seller: site.name,
        secretHash: hashOf(secret),
        version: 1,
        offerId,
        title: offer.title,
        monthly: isMonthly(offer),
        asks: made.status === "asked" ? 1 : 0,
        buyer: { contact, ...(name ? { name } : {}), ...(words ? { note: words } : {}) },
        createdAt: iso(),
        updatedAt: iso(),
        history: [event],
      };
      // First, so a price that cannot be signed leaves nothing behind.
      const view = await buyerView(deal);
      await store.transaction(async (tx) => {
        // Removed a moment ago. Its deals went with it.
        if (!(await tx.get<SiteRecord>(SITES, site.id))) throw noOffer();
        tx.set(DEALS, id, deal);
      });
      if (deal.status === "asked") await tell(deal, "asked");
      return { ...view, token: `${id}.${secret}` };
    },

    async read(token) {
      const deal = await store.get<StoredDeal>(DEALS, await byToken(token));
      if (!deal) throw noDeal();
      return buyerView(deal);
    },

    async change(token, input) {
      const id = await byToken(token);
      const step = read(buyerDealStepSchema, input);
      await countUse(store, now(), [
        { key: `deal change ${id}`, max: 60, windowMs: HOUR_MS, message: "This deal changed many times. Try again later." },
      ]);
      const { deal, changed } = await update(id, async (from) => {
        if (step.do === "accept" && (from.status === "accepted" || from.status === "won") && from.price.total.amount === step.total) {
          return from;
        }
        if (!isOpen(from)) throw conflict("This deal is closed, so it cannot change any more.");
        if (step.do === "terms") return takeTerms(from, step.terms);
        const current = await currentOf(from);
        if (!current || endOf(from, current.offer)) throw conflict("This price ended. Choose the terms again to get a new one.");
        const { total, perUnit } = from.price;
        if (step.do === "ask") {
          if (from.asks >= MAX_ASKS) throw tooManyAsks();
          if (from.decidedBy !== "nobody" && step.target >= perUnit.amount) {
            throw new XvoisError("VALIDATION_FAILED", "You already have this price or a better one.");
          }
          const target = { amount: step.target, currency: perUnit.currency };
          const event: DealEvent = { at: iso(), by: "buyer", what: "asked" };
          return { ...from, status: "asked", target, asks: from.asks + 1, history: [...from.history, event] };
        }
        if (from.decidedBy === "nobody") throw conflict("The seller has not given a price for this yet.");
        if (total.amount !== step.total) throw conflict("The price is not the one you saw. Look at it again.");
        const quote = await quoteOf(from, current.site, current.offer);
        if (quote.totals.total.amount !== step.total) throw conflict("The price is not the one you saw. Look at it again.");
        return { ...from, status: "accepted", quote, history: [...from.history, { at: iso(), by: "buyer", what: "accepted", total }] };
      });
      if (changed && (deal.status === "asked" || deal.status === "accepted")) await tell(deal, deal.status);
      return buyerView(deal);
    },

    async list(actor, input) {
      const { siteId, site } = await ownSite(actor, input);
      const found: Array<{ id: string; data: StoredDeal }> = [];
      for (let after: string | undefined; ; ) {
        const page = await store.list<StoredDeal>(DEALS, {
          where: { field: "siteId", value: siteId },
          limit: 500,
          ...(after ? { after } : {}),
        });
        found.push(...page);
        after = page.at(-1)?.id;
        if (page.length < 500) break;
      }
      const offers = site?.mayQuote ? pricedOffers(site) : [];
      const byId = new Map(offers.map((offer) => [offer.id, offer]));
      const rules = await storedRules(siteId);
      const newest = found.reverse();
      const waiting = newest.filter(({ data }) => data.status === "asked");
      const others = newest.filter(({ data }) => data.status !== "asked").slice(0, SHOWN);
      return {
        deals: [...waiting, ...others].map(({ id, data }) => ownerView(id, data, endOf(data, byId.get(data.offerId)))),
        rules: rules.map(({ rule }) => rule),
        stopped: rules.flatMap(({ rule, fingerprint }) => {
          const offer = byId.get(rule.offerId);
          return offer && offerFingerprint(offer) !== fingerprint ? [rule.offerId] : [];
        }),
        offers: offers.flatMap((offer) =>
          offer.price.amount ? [{ offerId: offer.id, title: offer.title, monthly: isMonthly(offer), price: offer.price.amount }] : [],
        ),
      };
    },

    async saveRule(actor, input, given) {
      const { siteId, domain, site } = await ownSite(actor, input);
      const rule = read(dealRuleSchema, given);
      const offer = site?.mayQuote ? pricedOffers(site).find(({ id }) => id === rule.offerId) : undefined;
      if (!offer) throw new XvoisError("NOT_FOUND", "Your agent has no approved price with this name. Approve it and go live first.");
      if (rule.yearlyBps !== undefined && !isMonthly(offer)) {
        throw new XvoisError("VALIDATION_FAILED", "Only a price per month can be paid a year in advance.");
      }
      await changeRules(siteId, (rules) => {
        const next = [...rules.filter((item) => item.rule.offerId !== rule.offerId), { rule, fingerprint: offerFingerprint(offer) }];
        if (next.length > MAX_RULES) throw new XvoisError("VALIDATION_FAILED", `You can have rules for ${MAX_RULES} prices.`);
        return next;
      });
      await note(actor, domain, "rule saved");
    },

    async removeRule(actor, input, offerId) {
      const { siteId, domain } = await ownSite(actor, input);
      await changeRules(siteId, (rules) => rules.filter(({ rule }) => rule.offerId !== offerId));
      await note(actor, domain, "rule removed");
    },

    async decide(actor, input, id, given, seen) {
      const { siteId, domain } = await ownSite(actor, input);
      const step = read(ownerDealStepSchema, given);
      if (!/^\d{13}-[0-9a-f]{48}$/.test(id)) throw noDeal();
      const { deal } = await update(id, async (from) => {
        if (from.siteId !== siteId) throw noDeal();
        if (seen !== undefined && seen !== from.updatedAt) throw conflict("The buyer changed this deal. Look at it again.");
        const at = iso();
        const { target: _target, ...rest } = from;
        if (step.do === "payLink") {
          if (from.status !== "accepted") throw conflict("A payment link is only for a price that the buyer agreed to.");
          if (!(await stillSeller(from))) throw conflict("Your agent is not live now. Put it live first, so the buyer sees the link.");
          return { ...from, payLink: readBuyLink(step.url), history: [...from.history, { at, by: "owner", what: "payLink" }] };
        }
        if (step.do === "won") {
          if (from.status !== "accepted") throw conflict("Only a price that the buyer agreed to can be won.");
          return { ...from, status: "won", history: [...from.history, { at, by: "owner", what: "won" }] };
        }
        if (step.do === "lost") {
          if (!isOpen(from) && from.status !== "accepted") throw conflict("This deal is closed already.");
          const history: DealEvent[] = [...from.history, { at, by: "owner", what: "lost" }];
          return { ...from, status: "lost", history, ...(step.reason ? { reason: step.reason } : {}) };
        }
        if (from.status !== "asked") throw conflict("The buyer does not wait for a price any more.");
        const current = await currentOf(from);
        if (!current) throw conflict("Your agent does not offer this price now. Approve it and go live first.");
        if (step.do === "keep" && from.decidedBy !== "nobody") {
          if (endOf(from, current.offer) === "changed") {
            throw conflict("The listed price changed, so the earlier price cannot stay. Offer a discount from the new price.");
          }
          // The time can run out while the buyer waits for this answer, so it starts again.
          return {
            ...rest,
            status: "offered",
            validUntil: iso(now() + VALID_MS),
            history: [...from.history, { at, by: "owner", what: "kept", total: from.price.total }],
          };
        }
        const discountBps = step.do === "offer" ? step.discountBps : 0;
        const promised = from.decidedBy !== "nobody" && !endOf(from, current.offer);
        if (promised && discountBps < from.price.discountBps) {
          throw conflict("The buyer already has a better price than this. Keep that price instead.");
        }
        const price = priceOf(current.site, current.offer, from.unit, from.price, discountBps);
        return {
          ...rest,
          status: "offered",
          decidedBy: "owner",
          price,
          fingerprint: offerFingerprint(current.offer),
          validUntil: iso(now() + VALID_MS),
          history: [...from.history, { at, by: "owner", what: "offered", total: price.total }],
        };
      });
      await note(actor, domain, step.do);
      return ownerView(id, deal, endOf(deal, (await currentOf(deal))?.offer));
    },
  };
}
