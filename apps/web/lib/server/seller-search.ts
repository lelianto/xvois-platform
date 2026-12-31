import { isDirectlyPriced } from "@xvois/compiler";
import { clientKey, countUse, type Glances } from "@xvois/onboarding";
import { describeOffer, type ExcerptSelector } from "@xvois/runtime";
import { XvoisError } from "@xvois/shared";
import type { Store } from "@xvois/store";
import { z } from "zod";
import {
  type FoundAgent,
  type OtherWebsite,
  SEARCH_CURRENCIES,
  SEARCH_UNITS,
  type SearchBudget,
  type SearchResult,
  siteAddress,
} from "../seller-search";
import { type Api, refuse } from "./api";
import { logError } from "./log";
import { getPlatform } from "./platform";
import { canQuote } from "./quote-desk";
import { getSellers, isLive, type Seller, type SellerDirectory } from "./sellers";
import { type WebSearch, webSearchFromEnv } from "./web-search";

const MAX_AGENTS = 5;
const MAX_WEBSITES = 6;
const MAX_ARTICLES = 3;
/** Sellers that the model sees at once. More would not fit in one question. */
const MAX_COMPARED = 40;
const HOUR_MS = 3_600_000;

/** Words that nearly every need or seller has, in Indonesian and English. They say nothing about what is sold. */
const COMMON = new Set(
  `ada agar aplikasi atau bagi bagus bahasa baik biaya bisnis bulan bulanan buat butuh cari dalam dan dari dengan di gratis harga hari
  indonesia ingin jasa jumlah juta kecil ke kami kantor layanan mau murah oleh online pada paket per perusahaan ribu saya sebuah situs
  software sistem tahun terbaik toko untuk usaha website yang about and any app are best business buy can cheap company every for free
  from get have need month monthly offer online our plan plans price prices pricing service services shop site some team that the tool
  under user users want web with year yearly you your`.split(/\s+/),
);

const wordsOf = (text: string): string[] =>
  (
    text
      .normalize("NFKC")
      .toLowerCase()
      .match(/\p{L}[\p{L}\p{N}]{2,}/gu) ?? []
  ).filter((word) => !COMMON.has(word));

/** `email` and `emails` are the same word here, `car` and `care` are not. */
const alike = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));

/** What a seller offers, in the words that its owner approved. */
export function profileOf(seller: Seller): string {
  const { offers, pages } = seller.approved();
  const sold = offers.slice(0, 8).map(({ title, description }) => (description ? `${title}: ${description}` : title));
  return [`${seller.name} (${seller.domain})`, ...sold, pages[0]?.text.slice(0, 300) ?? ""].join(". ").replace(/\s+/g, " ").slice(0, 900);
}

export function agentOf(seller: Seller, budget?: SearchBudget): FoundAgent {
  const { offers } = seller.approved();
  const comparable = budget ? offers.filter((offer) => isDirectlyPriced(offer) && offer.price.billingUnit === budget.billingUnit) : offers;
  const matches = budget
    ? comparable.filter(({ price: { amount } }) => amount?.currency === budget.currency && amount.amount <= budget.amount)
    : offers;
  const otherCurrencies = budget
    ? [...new Set(comparable.flatMap(({ price: { amount } }) => (amount && amount.currency !== budget.currency ? [amount.currency] : [])))]
    : [];
  const quote = canQuote(seller);
  return {
    domain: seller.domain,
    name: seller.name,
    ...(otherCurrencies.length ? { otherCurrencies } : {}),
    // The same words as in the answers of the agent, without the title in front.
    offers: matches.slice(0, 3).map((offer) => ({
      title: offer.title,
      price: describeOffer(offer).slice(offer.title.length + 2),
      // Nothing is signed for a free plan.
      ...(quote && isDirectlyPriced(offer) && offer.price.amount?.amount ? { quoteOfferId: offer.id } : {}),
    })),
  };
}

/** Those that share a word with the need, best first. Costs nothing, so programs may use it as well. */
export function sellersByWords(need: string, sellers: readonly Seller[]): Seller[] {
  const wanted = [...new Set(wordsOf(need))];
  return sellers
    .map((seller) => {
      const words = wordsOf(profileOf(seller));
      return { seller, hits: wanted.filter((word) => words.some((other) => alike(word, other))).length };
    })
    .filter(({ hits }) => hits > 0)
    .sort((a, b) => b.hits - a.hits)
    .map(({ seller }) => seller);
}

export type SellerSearch = (input: { text: string; client: string; budget?: SearchBudget }) => Promise<SearchResult>;

export function createSellerSearch(options: {
  sellers: SellerDirectory;
  glances: Pick<Glances, "shown">;
  store: Store;
  /** Finds agents by meaning. Without it, or when it fails, the words are compared. */
  select?: ExcerptSelector;
  /** Undefined while no search engine is set up. */
  webSearch?: WebSearch;
  now?: () => number;
}): SellerSearch {
  const { sellers, glances, store, select, webSearch, now = Date.now } = options;

  async function agentAt(host: string): Promise<Seller | undefined> {
    const bare = host.replace(/^www\./, "");
    for (const name of [host, bare, `www.${bare}`]) {
      const seller = await sellers.find(name);
      if (seller && isLive(seller)) return seller;
    }
    return undefined;
  }

  async function agentsFor(need: string, live: Seller[]): Promise<Seller[]> {
    const compared = live.slice(0, MAX_COMPARED);
    if (select && compared.length > 0) {
      try {
        const question = `Which of these sellers offers what this buyer needs? The need: ${need}`;
        const { answered, picks } = await select({ question, excerpts: compared.map(profileOf) });
        return answered ? [...new Set(picks)].flatMap((pick) => compared[pick] ?? []) : [];
      } catch {
        // The model reports its own problems. The buyer still gets a search.
      }
    }
    return sellersByWords(need, compared);
  }

  async function searchWeb(need: string, client: string) {
    if (!webSearch) return { web: "off" as const, pages: [] };
    try {
      // The engines allow few searches a day, so one visitor cannot use them all.
      const key = `web search ${clientKey(client)}`;
      await countUse(store, now(), [{ key, max: 8, windowMs: HOUR_MS, message: "You searched a lot. Try again later." }]);
      const { pages } = await webSearch(need);
      const shown = await glances.shown(pages.map(({ url }) => new URL(url).hostname));
      return { web: "searched" as const, pages: pages.filter(({ url }) => shown.has(new URL(url).hostname)) };
    } catch (error) {
      if (!(error instanceof XvoisError)) throw error;
      return { web: error.code === "RATE_LIMITED" ? ("limited" as const) : ("failed" as const), pages: [] };
    }
  }

  return async ({ text, client, budget }) => {
    const address = siteAddress(text);
    if (address) {
      const host = new URL(address).hostname;
      const seller = await agentAt(host);
      if (seller) return { kind: "address", host, agent: agentOf(seller, budget), websites: [] };
      const shown = (await glances.shown([host])).has(host);
      return { kind: "address", host, websites: shown ? [{ host: host.replace(/^www\./, ""), url: address, title: "" }] : [] };
    }

    const live = await sellers.live();
    const listed = (await agentsFor(text, live)).map((seller) => agentOf(seller, budget));
    const fitsBudget = (agent: FoundAgent) => !budget || agent.offers.length > 0;
    const found = listed.some(fitsBudget) ? { web: "skipped" as const, pages: [] } : await searchWeb(text, client);
    const joined = new Map(live.map((seller) => [seller.domain.replace(/^www\./, ""), seller]));
    // The web can know that a seller fits when its own words do not say so.
    for (const { host, article } of found.pages) {
      const seller = joined.get(host);
      if (seller && !article && !listed.some(({ domain }) => domain === seller.domain)) listed.push(agentOf(seller, budget));
    }
    const agents = listed.filter(fitsBudget).slice(0, MAX_AGENTS);
    const others = agents.length ? [] : found.pages.filter(({ host }) => !joined.has(host));
    const plain = ({ host, url, title }: OtherWebsite): OtherWebsite => ({ host, url, title });
    const otherCurrencies = [...new Set(listed.flatMap((seller) => seller.otherCurrencies ?? []))];
    return {
      kind: "need",
      agents,
      ...(otherCurrencies.length ? { otherCurrencies } : {}),
      websites: others
        .filter(({ article }) => !article)
        .slice(0, MAX_WEBSITES)
        .map(plain),
      articles: others
        .filter(({ article }) => article)
        .slice(0, MAX_ARTICLES)
        .map(plain),
      web: found.web,
    };
  };
}

export interface SearchHttp {
  search(request: Request): Promise<Response>;
  website(request: Request): Promise<Response>;
}

const searchInput = z.strictObject({
  text: z.string().trim().min(1).max(300),
  budget: z
    .strictObject({
      amount: z.number().int().positive(),
      currency: z.enum(SEARCH_CURRENCIES),
      billingUnit: z.enum(SEARCH_UNITS),
    })
    .optional(),
});

export function createSearchHttp(options: { api: Api; search: SellerSearch; glances: Pick<Glances, "read"> }): SearchHttp {
  const { api, search, glances } = options;
  return {
    search: api.open({ body: searchInput }, ({ body, client }) =>
      search({ text: body.text, client, ...(body.budget ? { budget: body.budget } : {}) }),
    ),
    website: api.open({ body: z.strictObject({ url: z.string().min(1).max(2_000) }) }, ({ body, client }) =>
      glances.read({ ...body, client }),
    ),
  };
}

let shared: SearchHttp | undefined;
let sellerSearch: SellerSearch | undefined;

export function getSellerSearch(): SellerSearch {
  if (!sellerSearch) {
    const { store, siteTools, agentModel } = getPlatform();
    sellerSearch = createSellerSearch({
      sellers: getSellers(),
      glances: siteTools.glances,
      store,
      select: agentModel?.("search"),
      webSearch: webSearchFromEnv(process.env, store),
    });
  }
  return sellerSearch;
}

/** Runs one route. A server that is not set up right gives the same form of error as every other problem. */
export async function searchRoute(work: (http: SearchHttp) => Promise<Response>): Promise<Response> {
  try {
    if (!shared) {
      const { api, siteTools } = getPlatform();
      shared = createSearchHttp({ api, search: getSellerSearch(), glances: siteTools.glances });
    }
    return await work(shared);
  } catch (error) {
    logError("search failed", error);
    return refuse("ACTION_FAILED", "Something went wrong. Try again later.", 500);
  }
}
