import { type Answer, answerQuestion, buyLinkFor, type Deals, type ResultCounts, type ResultSource } from "@xvois/onboarding";
import type { ExcerptSelector } from "@xvois/runtime";
import {
  buildAgentCard,
  createSellerActions,
  toAgentSkills,
  type A2aActionSet,
  type A2AAgentCard,
  type OfferObservation,
  type SellerDeals,
} from "@xvois/protocol-adapters";
import { XVOIS_VERSION, XvoisError } from "@xvois/shared";
import { quoteJwks } from "../quote-jwks";
import type { Commerce } from "./commerce";
import { logError } from "./log";
import { clientAddress } from "./rate-limit";
import type { CountResult } from "./results";
import { isLive, publicKeyOf, type Seller, type SellerDirectory } from "./sellers";

const questionWords = (value: string): string =>
  (
    value
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? []
  ).join(" ");
const OFFER_REFERENCE = /\b(?:itu|tersebut|this (?:plan|offer)|that (?:plan|offer)|does it|is it|it include)\b/i;
const TAX_QUESTION = /\b(?:pajak\w*|ppn|tax(?:es)?|vat)\b/i;
const GENERAL_TAX_QUESTION = /^(?:(?:is )?(?:the )?tax included|pajaknya (?:sudah )?termasuk)$/;

export interface SellerAgents {
  /** Public facts about every live agent. */
  list(): Promise<Array<{ domain: string; name: string; card: string; endpoint: string }>>;
  /** The three below are undefined for a domain without a live agent. */
  card(domain: string): Promise<A2AAgentCard | undefined>;
  /** `source` says who asks, for the owner's numbers. */
  actions(domain: string, source?: ResultSource): Promise<A2aActionSet | undefined>;
  ask(domain: string, question: string, offerId?: string): Promise<Answer | undefined>;
  /** The publication policy and the public JWK Set for the seller's signing key. */
  keys(domain: string): Promise<({ domain: string; verification?: "xvois" } & ReturnType<typeof quoteJwks>) | undefined>;
  comparison(domain: string): Promise<Array<{ offerId: string; description: string; emailsPerPack: number; maxPacks: number }>>;
}

/** One agent per seller, built from what the owner approved. It is live while one approval is valid. */
export function createSellerAgents(options: {
  sellers: SellerDirectory;
  commerce: Commerce;
  siteUrl: string;
  /** Hears what every agent did. */
  count?: CountResult;
  /** Picks quotes by meaning. Without it, or when it fails, the search compares words. */
  model?: (seller: string) => ExcerptSelector;
  sellerAvailability?: (seller: string, offerId: string, request: Record<string, unknown>) => Promise<OfferObservation | undefined>;
  /** Asked on every use. Undefined while deals are turned off. */
  deals?: () => Deals | undefined;
}): SellerAgents {
  const { sellers, commerce, siteUrl } = options;
  const address = (domain: string, path: string) => `${siteUrl}/agents/${domain}/${path}`;

  async function findLive(domain: string, fresh = false): Promise<Seller | undefined> {
    const seller = await sellers.find(domain, fresh ? { fresh: true } : undefined);
    return seller && isLive(seller) ? seller : undefined;
  }

  async function answer(seller: Seller, question: string, offerId?: string) {
    const approved = seller.approved();
    const words = questionWords(question);
    const named = approved.offers.filter(({ title }) => {
      const name = questionWords(title);
      return name && ` ${words} `.includes(` ${name} `);
    });
    const followUp = OFFER_REFERENCE.test(words) || GENERAL_TAX_QUESTION.test(words);
    const context = followUp && named.length === 0 ? approved.offers.find(({ id }) => id === offerId) : undefined;
    const offer = named.length === 1 ? named[0] : context;
    if (offer && TAX_QUESTION.test(words)) {
      const treatment = offer.price.tax.treatment;
      const bahasa = /\b(?:pajak\w*|ppn|termasuk)\b/i.test(words);
      const known = treatment === "included" || treatment === "excluded";
      const text = bahasa
        ? known
          ? `Pajak ${treatment === "included" ? "sudah termasuk dalam" : "ditambahkan pada"} harga ${offer.title}.`
          : `Informasi pajak untuk ${offer.title} belum tersedia.`
        : known
          ? `Tax is ${treatment === "included" ? "included in" : "added to"} the price of ${offer.title}.`
          : `Tax information for ${offer.title} is unavailable.`;
      return { text, answered: true, offerIds: [offer.id], sources: offer.source.adapter === "owner" ? [] : [offer.source.url] };
    }
    const scopedQuestion = context ? `${question} (${context.title})` : question;
    if (options.model) {
      try {
        return await answerQuestion(scopedQuestion, approved, seller.name, options.model(seller.domain));
      } catch {
        // The model reports its own problems. The buyer still gets an answer.
      }
    }
    return answerQuestion(scopedQuestion, approved, seller.name);
  }

  async function count(seller: Seller, source: ResultSource, ...kinds: Array<keyof ResultCounts>) {
    if (seller.siteId) await options.count?.(seller.siteId, source, kinds);
  }

  async function ask(seller: Seller, source: ResultSource, question: string, offerId?: string): Promise<Answer> {
    const reply = await answer(seller, question, offerId);
    const [answerOfferId] = reply.offerIds ?? [];
    const buyUrl =
      reply.answered && reply.offerIds?.length === 1 && answerOfferId ? buyLinkFor(seller.approved().buyLinks, answerOfferId) : undefined;
    await count(
      seller,
      source,
      "questions",
      ...(reply.answered ? [] : ["unanswered" as const]),
      ...(buyUrl ? ["linksGiven" as const] : []),
    );
    return { ...reply, ...(buyUrl ? { buyUrl } : {}) };
  }

  /** Undefined when the owner has no rules, so the card never names something that cannot be done. */
  async function dealsOf({ domain, siteId, key, quotesPaused }: Seller): Promise<SellerDeals | undefined> {
    const deals = options.deals?.();
    if (!deals || !siteId || !key || quotesPaused) return undefined;
    // Without them the agent still answers questions and signs quotes.
    const offers = await deals.offers(domain).catch((error: unknown) => {
      logError("the deals of a seller could not be read", error);
      return [];
    });
    if (offers.length === 0) return undefined;
    return {
      offers,
      price: (input) => deals.estimate({ domain, ...input }),
      async open(input, call) {
        const client = clientAddress({ get: (name) => call.header(name) ?? null });
        const { token, ...view } = await deals.open({ domain, client, ...input });
        return { ...view, token, dealUrl: `${siteUrl}/deals/${token}` };
      },
      async read(token) {
        const view = await deals.read(token);
        // A deal names the domain that the owner proved, which has no `www.`.
        if (view.deal.domain !== domain.replace(/^www\./, "")) throw new XvoisError("NOT_FOUND", "There is no deal at this address.");
        return view;
      },
    };
  }

  async function actionsOf(seller: Seller, source: ResultSource = "agent"): Promise<A2aActionSet> {
    const deals = await dealsOf(seller);
    const buyUrl = (offerId: string) => buyLinkFor(seller.approved().buyLinks, offerId);
    return createSellerActions({
      sellerName: seller.name,
      async ask(question, offerId) {
        const { text, ...data } = await ask(seller, source, question, offerId);
        return { text, data: { ...data, seller: seller.domain, basis: "owner_approved" } };
      },
      listOffers: async () => seller.approved().offers,
      comparison: (offerId) => seller.approved().comparison?.[offerId],
      onLinksGiven: () => count(seller, source, "linksGiven"),
      buyUrl,
      checkAvailability: (offer, request) => options.sellerAvailability?.(seller.domain, offer.id, request) ?? Promise.resolve(undefined),
      ...(seller.key && !seller.quotesPaused
        ? {
            async requestQuote(input) {
              const quote = await commerce.requestQuote({ ...input, seller: seller.domain }, source);
              if (buyUrl(input.offerId)) await count(seller, source, "linksGiven");
              return quote;
            },
          }
        : {}),
      ...(deals ? { deals } : {}),
    });
  }

  return {
    async comparison(domain) {
      const seller = await findLive(domain);
      if (!seller || !seller.key || seller.quotesPaused) return [];
      const { offers, comparison } = seller.approved();
      return offers
        .flatMap(({ id, description }) => {
          const pack = comparison?.[id];
          return pack ? [{ offerId: id, description, ...pack }] : [];
        })
        .slice(0, 6);
    },
    async list() {
      return (await sellers.live()).map(({ domain, name }) => ({
        domain,
        name,
        card: address(domain, "agent-card.json"),
        endpoint: address(domain, "a2a"),
      }));
    },
    async card(domain) {
      const seller = await findLive(domain);
      if (!seller) return undefined;
      return buildAgentCard({
        name: seller.name,
        description: `Answers questions about ${seller.domain} from prices and pages that its owner approved. Hosted by XVOIS.`,
        version: seller.bundle.manifest.xvois?.bundleVersion ?? XVOIS_VERSION,
        endpointUrl: address(seller.domain, "a2a"),
        acceptsText: true,
        skills: toAgentSkills((await actionsOf(seller)).actions),
      });
    },
    async actions(domain, source) {
      const seller = await findLive(domain);
      return seller && actionsOf(seller, source);
    },
    async ask(domain, question, offerId) {
      const seller = await findLive(domain);
      return seller && ask(seller, "page", question, offerId);
    },
    async keys(domain) {
      const seller = await findLive(domain, true);
      if (!seller?.key || seller.quotesPaused) return undefined;
      const { privateKey, keyId } = seller.key;
      return {
        domain: seller.domain,
        ...quoteJwks(keyId, publicKeyOf(privateKey)),
        ...(seller.hostedQuoteKey ? { verification: "xvois" } : {}),
      };
    },
  };
}
