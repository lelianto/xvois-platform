import { billingUnitSchema, moneySchema, offerKindSchema, type Offer } from "@xvois/compiler";
import type { Order } from "@xvois/commerce";
import { XvoisError } from "@xvois/shared";
import { z } from "zod";
import { guarded } from "./a2a-commerce.js";
import { defineA2aAction, taskNotFound, type A2aAction, type A2aActionSet, type A2aCallContext } from "./a2a-server.js";

export interface SellerActionsOptions {
  /** Shown in the skill texts. */
  sellerName: string;
  /** Answers from content the owner approved. `text` is for people, `data` for programs. */
  ask(question: string, offerId?: string): Promise<{ text: string; data: Record<string, unknown> }>;
  listOffers(): Promise<Offer[]>;
  comparison?(offerId: string): { emailsPerPack: number; maxPacks: number } | undefined;
  onLinksGiven?(): Promise<void>;
  checkAvailability?(offer: Offer, request: Record<string, unknown>): Promise<OfferObservation | undefined>;
  /** Where a buyer of this price goes on, at the seller. The offer and the signed quote do not have it. */
  buyUrl?(offerId: string): string | undefined;
  /** Left out when the seller has no signing key, so the card never offers a quote that cannot be signed. */
  requestQuote?(input: { offerId: string; request?: Record<string, unknown> }): Promise<Order["quote"]>;
  /** Left out when no price has rules of the owner. */
  deals?: SellerDeals;
}

export interface SellerDealTerms {
  quantity: number;
  payment: "monthly" | "yearly";
}

/** What an agent can do about a deal. Agreeing is not a part of it, because that is up to a person on the page of the deal. */
export interface SellerDeals {
  /** Prices that the owner made rules for. */
  offers: Array<{ offerId: string; title: string; unit: string; monthly: boolean; yearly: boolean; maxQuantity: number }>;
  /** Stores nothing. `target` is a price for one unit. */
  price(input: { offerId: string; terms: SellerDealTerms; target?: number }): Promise<object>;
  open(
    input: { offerId: string; terms: SellerDealTerms; contact: string; name?: string; note?: string },
    call: A2aCallContext,
  ): Promise<SellerDealView & { token: string; dealUrl: string }>;
  read(token: string): Promise<SellerDealView>;
}

interface SellerDealView {
  deal: { status: string };
  quote?: object;
}

export interface OfferObservation {
  state: Offer["availability"]["state"];
  checkedAt: string;
  unitPrice?: NonNullable<Offer["price"]["amount"]>;
}

const MAX_QUESTION = 1_000;
const offerRequest = {
  offerId: z.string().trim().min(1).max(200).describe("The id of an offer from search_offers"),
  request: z.record(z.string(), z.unknown()).optional().describe("What the price depends on, for example { quantity: 2 }"),
};
const offerSearch = z.strictObject({
  query: z.string().trim().min(1).max(200).optional(),
  offerIds: z.array(offerRequest.offerId).min(1).max(20).optional(),
  kind: offerKindSchema.optional(),
  billingUnit: billingUnitSchema.optional(),
  currency: moneySchema.shape.currency.optional().describe("The currency of the advertised price, for example USD"),
  maxUnitPrice: moneySchema
    .extend({ amount: z.number().int().nonnegative() })
    .optional()
    .describe(
      "The most for one unit, before taxes and fees. The amount is in the smallest unit of the currency: 2000 with USD means 20.00",
    ),
  limit: z.number().int().min(1).max(50).default(20),
});

const dealTerms = {
  offerId: offerRequest.offerId,
  quantity: z.number().int().min(1).max(80_000),
  payment: z.enum(["monthly", "yearly"]).default("monthly"),
};

/** What each action takes, without `action`. Other protocols describe the same actions from here. */
export const SELLER_ACTION_INPUTS = {
  ask: z.strictObject({ question: z.string().trim().min(1).max(MAX_QUESTION), offerId: offerRequest.offerId.optional() }),
  list_offers: z.strictObject({}),
  search_offers: offerSearch,
  check_availability: z.strictObject(offerRequest),
  request_quote: z.strictObject(offerRequest),
  price_deal: z.strictObject({
    ...dealTerms,
    target: z
      .number()
      .int()
      .positive()
      .max(Number.MAX_SAFE_INTEGER)
      .optional()
      .describe("A price for one unit that the buyer hopes for, in the smallest unit of the currency"),
  }),
  request_deal: z.strictObject({
    ...dealTerms,
    contact: z.string().min(1).max(600).describe("An email address or phone number of a person who agreed that the seller sees it"),
    name: z.string().min(1).max(200).optional(),
    note: z.string().min(1).max(2_000).optional(),
  }),
  get_deal: z.strictObject({ token: z.string().min(1).max(200) }),
};

const hasAgreed = ({ status }: SellerDealView["deal"]) => status === "accepted" || status === "won";

function dealActions(sellerName: string, deals: SellerDeals): A2aAction[] {
  const units = deals.offers.map(({ offerId, unit }) => `${offerId} (one is a ${unit})`).join(", ");
  return [
    defineA2aAction({
      id: "price_deal",
      name: "Price a quantity",
      description: `Work out what ${sellerName} asks for a quantity, paid monthly or a year in advance, without storing anything. The same terms always give the same price. \`better\` lists terms with a lower price for one unit. With \`target\`, the price for one unit in minor units, those that reach it come first. Without \`price\` only the seller can answer, so use request_deal. Offers: ${units}.`,
      tags: ["commerce", "deals"],
      examples: [JSON.stringify({ action: "price_deal", offerId: "<offer id>", quantity: 50, payment: "yearly" })],
      input: SELLER_ACTION_INPUTS.price_deal,
      run: ({ offerId, quantity, payment, target }) =>
        guarded("new", async () => ({
          data: { estimate: await deals.price({ offerId, terms: { quantity, payment }, ...(target ? { target } : {}) }) },
        })),
    }),
    defineA2aAction({
      id: "request_deal",
      name: "Request a deal",
      description: `Ask ${sellerName} for a price that holds for some days. Send \`contact\`, an email address or phone number, only when that person agreed to it: the seller sees it. The answer has \`dealUrl\`, a secret address where a person can agree. It is not an order, and an agent cannot agree.`,
      tags: ["commerce", "deals"],
      examples: [
        JSON.stringify({
          action: "request_deal",
          offerId: "<offer id>",
          quantity: 50,
          payment: "yearly",
          contact: "buyer@company.example",
        }),
      ],
      input: SELLER_ACTION_INPUTS.request_deal,
      run: ({ offerId, quantity, payment, contact, name, note }, call) =>
        guarded("new", async () => {
          const opened = await deals.open(
            { offerId, terms: { quantity, payment }, contact, ...(name ? { name } : {}), ...(note ? { note } : {}) },
            call,
          );
          return {
            text: `Nothing is agreed or ordered yet. A person decides at ${opened.dealUrl}. Keep this address secret.`,
            data: { ...opened, agreed: false },
          };
        }),
    }),
    defineA2aAction({
      id: "get_deal",
      name: "Look at a deal",
      description:
        "Read a deal again with the token from request_deal, for example to see the seller's answer. `payLink` is where the person pays an agreed deal, at the seller.",
      tags: ["commerce", "deals"],
      examples: [JSON.stringify({ action: "get_deal", token: "<token>" })],
      input: SELLER_ACTION_INPUTS.get_deal,
      run: ({ token }) =>
        guarded("new", async () => {
          const view = await deals.read(token);
          return { data: { ...view, agreed: hasAgreed(view.deal) } };
        }),
    }),
  ];
}

const words = (text: string): string[] =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];

function matchesOffer(offer: Offer, { query, offerIds, kind, billingUnit, currency, maxUnitPrice }: z.output<typeof offerSearch>): boolean {
  if (offerIds && !offerIds.includes(offer.id)) return false;
  if (kind && offer.kind !== kind) return false;
  if (billingUnit && offer.price.billingUnit !== billingUnit) return false;
  if (currency || maxUnitPrice) {
    // Compare an advertised unit price, including the upper end when one is published.
    const price = offer.price.amount ?? offer.price.maxAmount ?? offer.price.minAmount;
    if (!price || (currency && price.currency !== currency)) return false;
    if (maxUnitPrice && (price.currency !== maxUnitPrice.currency || price.amount > maxUnitPrice.amount)) return false;
  }
  if (!query) return true;
  const terms = words(query);
  const searchable = new Set(words([offer.title, offer.description, ...offer.terms.notes].join(" ")));
  return terms.length > 0 && terms.every((term) => searchable.has(term));
}

function priceChanged(offer: Offer, observed?: OfferObservation): boolean {
  const price = offer.price.amount;
  const reported = observed?.unitPrice;
  return Boolean(price && reported && (price.amount !== reported.amount || price.currency !== reported.currency));
}

/** The actions of one seller's own agent. A plain text message is a question. Nothing here places an order. */
export function createSellerActions(options: SellerActionsOptions): A2aActionSet {
  const { sellerName, requestQuote } = options;
  const buyUrl = (offerId: string) => options.buyUrl?.(offerId);
  async function findOffer(offerId: string): Promise<Offer> {
    const offer = (await options.listOffers()).find(({ id }) => id === offerId);
    if (!offer) throw new XvoisError("NOT_FOUND", "No published offer has this id.");
    return offer;
  }

  function buyUrlsFor(offers: Offer[]) {
    return Object.fromEntries(
      offers.flatMap(({ id }) => {
        const url = buyUrl(id);
        return url ? [[id, url]] : [];
      }),
    );
  }
  function comparisonFor(offers: Offer[]) {
    const packs = offers.flatMap(({ id }) => {
      const pack = options.comparison?.(id);
      return pack ? [[id, pack] as const] : [];
    });
    return packs.length ? { comparison: Object.fromEntries(packs) } : {};
  }

  function availabilityFor(offer: Offer, observed?: OfferObservation) {
    return observed
      ? { ...observed, basis: "seller_live", priceChanged: priceChanged(offer, observed) }
      : { state: "unknown", basis: "catalog_snapshot", observed: offer.availability };
  }

  return {
    actions: [
      defineA2aAction({
        id: "ask",
        name: `Ask ${sellerName}`,
        description: `Ask about ${sellerName} in plain text. The answer cites owner-approved prices and pages. If one offer has an approved checkout destination, buyUrl is where the buyer continues.`,
        tags: ["questions"],
        examples: ["How much does it cost?", JSON.stringify({ action: "ask", question: "How much does it cost?" })],
        input: SELLER_ACTION_INPUTS.ask,
        run: ({ question, offerId }) => guarded("new", () => options.ask(question, offerId)),
      }),
      defineA2aAction({
        id: "list_offers",
        name: "List approved prices",
        description: `List the current prices that the owner of ${sellerName} approved. \`buyUrls\` says by offer id where a buyer goes on.`,
        tags: ["commerce", "offers"],
        examples: [JSON.stringify({ action: "list_offers" })],
        input: SELLER_ACTION_INPUTS.list_offers,
        run: async () => {
          const offers = await guarded("new", options.listOffers);
          const buyUrls = buyUrlsFor(offers);
          if (Object.keys(buyUrls).length) await options.onLinksGiven?.();
          return {
            data: {
              offers,
              ...comparisonFor(offers),
              ...(Object.keys(buyUrls).length > 0 ? { buyUrls } : {}),
              ...(options.deals ? { deals: options.deals.offers } : {}),
            },
          };
        },
      }),
      defineA2aAction({
        id: "search_offers",
        name: "Search approved offers",
        description: "Find approved offers by id, keywords, kind, billing unit, currency, or advertised maximum unit price in minor units.",
        tags: ["commerce", "offers"],
        examples: [JSON.stringify({ action: "search_offers", query: "bike check", kind: "service" })],
        input: SELLER_ACTION_INPUTS.search_offers,
        run: async (filters) => {
          const matched = (await guarded("new", options.listOffers)).filter((offer) => matchesOffer(offer, filters));
          const offers = matched.slice(0, filters.limit);
          const buyUrls = buyUrlsFor(offers);
          if (Object.keys(buyUrls).length) await options.onLinksGiven?.();
          return {
            data: { offers, matched: matched.length, ...comparisonFor(offers), ...(Object.keys(buyUrls).length ? { buyUrls } : {}) },
          };
        },
      }),
      defineA2aAction({
        id: "check_availability",
        name: "Check current availability",
        description:
          "Check whether an approved offer is currently available. A catalog observation is returned separately when no live check is possible.",
        tags: ["commerce", "availability"],
        examples: [JSON.stringify({ action: "check_availability", offerId: "<offer id>" })],
        input: SELLER_ACTION_INPUTS.check_availability,
        run: async ({ offerId, request = {} }) =>
          guarded("new", async () => {
            const offer = await findOffer(offerId);
            const observation = await options.checkAvailability?.(offer, request);
            return { data: { offerId, availability: availabilityFor(offer, observation) } };
          }),
      }),
      ...(requestQuote
        ? [
            defineA2aAction({
              id: "request_quote",
              name: "Request a quote",
              description: "Get a signed quote for one approved price. `buyUrl` next to it says where a buyer goes on.",
              tags: ["commerce", "quotes"],
              examples: [JSON.stringify({ action: "request_quote", offerId: "<offer id>" })],
              input: SELLER_ACTION_INPUTS.request_quote,
              run: async (input) => {
                return guarded("new", async () => {
                  const offer = await findOffer(input.offerId);
                  const observation = await options.checkAvailability?.(offer, input.request ?? {});
                  if (observation?.state === "out_of_stock" || priceChanged(offer, observation)) {
                    throw new XvoisError(
                      "OFFER_INVALID",
                      "The seller reports this offer is unavailable or its approved price has changed.",
                    );
                  }
                  const quote = await requestQuote(input);
                  const url = quote.checkoutUrl ?? buyUrl(input.offerId);
                  return { data: { quote, availability: availabilityFor(offer, observation), ...(url ? { buyUrl: url } : {}) } };
                });
              },
            }),
          ]
        : []),
      ...(options.deals ? dealActions(sellerName, options.deals) : []),
    ],
    fromText: (text) => ({ action: "ask", question: text }),
    async getTask() {
      throw taskNotFound();
    },
    async cancelTask() {
      throw taskNotFound();
    },
  };
}
