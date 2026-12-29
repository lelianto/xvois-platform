import { isDirectlyPriced, type Offer } from "@xvois/compiler";
import { buyLinkFor, type Glance, clientKey, countUse } from "@xvois/onboarding";
import { XvoisError } from "@xvois/shared";
import { z } from "zod";
import {
  MAX_OFFERS,
  type VoisAnswer,
  type VoisLanguage,
  type VoisNeed,
  type VoisOffer,
  type VoisResult,
  gramsIn,
  spokenOffers,
  understandVois,
  voisLanguage,
} from "../vois-shop";
import { getCommerce } from "./commerce";
import { getPlatform } from "./platform";
import { createSellerAvailability } from "./seller-availability";
import { getSellerSearch, profileOf, sellersByWords } from "./seller-search";
import { type Seller, getSellers, isLive } from "./sellers";
import { type Candidate, inventsNumbers, voisChatFromEnv, type VoisHeard, type VoisTurn } from "./vois-chat";
import { needFrom } from "./vois-need";
import { checkedPlan } from "./vois-plans";

const BUYER = z.strictObject({
  message: z.string().trim().min(1).max(600),
  language: z.enum(["en", "id"]),
  earlier: z
    .array(z.strictObject({ author: z.enum(["buyer", "vois"]), text: z.string().max(400) }))
    .max(8)
    .default([]),
  shown: z.array(z.string().max(400)).max(MAX_OFFERS).default([]),
});
const CHECKOUT = z.strictObject({
  seller: z
    .string()
    .max(253)
    .regex(/^[a-z0-9]+(?:[.-][a-z0-9]+)+$/),
  offer: z
    .string()
    .max(64)
    .regex(/^[a-z][a-z0-9_]*$/),
  quantity: z.number().int().positive().max(1000),
  city: z.string().max(100).nullable(),
});
const STOP = new Set(
  "the a an of to for my me and or best with want buy find service services yang dari untuk atau produk layanan".split(" "),
);

function words(text: string) {
  return (
    text
      .toLowerCase()
      .normalize("NFKC")
      .replace(/\barabika\b/g, "arabica")
      .replace(/\bkopi\b/g, "coffee")
      .replace(/\btransaksional\b/g, "transactional")
      .match(/[\p{L}\p{N}]{2,}/gu) ?? []
  ).filter((word) => !STOP.has(word));
}

function matches(need: VoisNeed, text: string) {
  const found = words(text);
  return [need.product, ...(need.alsoCalled ?? [])].some((name) => {
    const expected = [...new Set(words(name))];
    const hits = expected.filter((word) => found.some((term) => term === word || (word.length > 3 && `${word}s` === term))).length;
    return expected.length !== 0 && hits >= Math.ceil(expected.length * 0.6);
  });
}

type Listed = { seller: Seller; offer: Offer; quantity: number };

/**
 * The offers of joined sellers that are what the buyer looks for. A plan is often only called "Start: 10,000 emails", so
 * an offer that does not say it itself is read next to what its seller does. Without a model, both have to fit the need.
 */
export async function offersThatFit(
  need: VoisNeed,
  listed: readonly Listed[],
  judge?: (need: VoisNeed, offers: Candidate[]) => Promise<number[] | undefined>,
): Promise<Listed[]> {
  const own = ({ seller, offer }: Listed) =>
    `${seller.bundle.manifest.xvois?.site?.title ?? seller.name} ${offer.title} ${offer.description}`;
  const open = listed.filter((item) => !matches(need, own(item)));
  const picks = open.length
    ? await judge?.(
        need,
        open.map(({ seller, offer }) => ({
          page: profileOf(seller),
          seller: seller.domain,
          offer: offer.title,
          text: offer.description,
        })),
      )
    : undefined;
  const wanted = new Set([need.product, ...(need.alsoCalled ?? [])].flatMap(words));
  const fits = open.filter((item, index) =>
    picks
      ? picks.includes(index)
      : matches(need, `${own(item)} ${profileOf(item.seller)}`) &&
        words(`${item.offer.title} ${item.offer.description}`).some(
          (word) => wanted.has(word) || (word.endsWith("s") && wanted.has(word.slice(0, -1))),
        ),
  );
  return listed.filter((item) => !open.includes(item) || fits.includes(item));
}

function https(value?: string): string | undefined {
  if (!value || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  if (url.protocol === "https:" && !url.username && !url.password) return url.href;
}

function packs(need: VoisNeed, packGrams: number | null) {
  if (!need.grams) return need.pieces ?? 1;
  if (!packGrams || need.grams % packGrams !== 0) return null;
  return need.grams / packGrams;
}

function within(need: VoisNeed, currency: string, amount: number) {
  return Number.isSafeInteger(amount) && (!need.budget || (need.budget.currency === currency && amount <= need.budget.amount));
}

function otherPeriod(need: VoisNeed, period: string) {
  return need.budget !== null && !need.anyPeriod && need.budget.billingUnit !== period;
}

function sponsored(domain: string) {
  return (process.env.XVOIS_SPONSORED_SELLERS || "").split(",").some((seller) => seller.trim().toLowerCase() === domain);
}

let model: ReturnType<typeof voisChatFromEnv> | undefined;
/** DeepSeek, which reads sentences and offers. Undefined without a key. */
function voisModel() {
  model ??= voisChatFromEnv(process.env, getPlatform().store);
  return model;
}

let checkAvailability: ReturnType<typeof createSellerAvailability> | undefined;

async function checkedOffer(seller: Seller, offer: Offer, quantity: number, city: string | null): Promise<VoisOffer | undefined> {
  checkAvailability ??= createSellerAvailability(process.env.XVOIS_SELLER_AVAILABILITY_URLS);
  const [quote, current] = await Promise.all([
    getCommerce().requestQuote({ seller: seller.domain, offerId: offer.id, request: { quantity } }, "page"),
    checkAvailability(seller.domain, offer.id, { quantity }),
  ]);
  if (current?.state === "out_of_stock") return undefined;
  const item = quote.lineItems.find(({ kind }) => kind === "item");
  if (
    !item?.unitAmount ||
    (current?.unitPrice && (current.unitPrice.currency !== item.unitAmount.currency || current.unitPrice.amount !== item.unitAmount.amount))
  )
    return undefined;
  const shippingKnown = offer.terms.fulfillment?.mode === "digital" || offer.terms.fulfillment?.mode === "pickup";
  const hasShipping = quote.lineItems.some(({ kind }) => kind === "shipping");
  const shipping = hasShipping ? quote.totals.shipping.amount : shippingKnown ? 0 : null;
  const tax = offer.price.tax.treatment === "included" || offer.price.tax.ratePercent !== undefined ? quote.totals.tax.amount : null;
  const source = https(offer.source.url) ?? https(seller.siteUrl);
  if (!source) return undefined;
  const { buyLinks } = seller.approved();
  const handoff = https(quote.checkoutUrl) ?? https(buyLinkFor(buyLinks, offer.id)) ?? source;
  return {
    kind: "catalog",
    id: offer.id,
    seller: seller.name,
    domain: seller.domain,
    title: offer.title,
    quantity,
    packGrams: gramsIn(offer.title) ?? gramsIn(offer.description),
    currency: quote.totals.total.currency,
    period: offer.price.billingUnit,
    items: quote.totals.subtotal.amount,
    shipping,
    tax,
    total:
      quote.priceBasis === "firm" && (shipping !== null || (!city && quote.checkoutUrl !== undefined)) ? quote.totals.total.amount : null,
    stock: current?.state === "in_stock" ? "confirmed" : "unknown",
    source,
    checkedAt: quote.issuedAt,
    sponsored: sponsored(seller.domain),
    quote,
    handoff,
  };
}

/** Titles of pages are often a slogan. Then the address says better who sells. */
function sellerName(name: string, host: string): string {
  const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  return name.length <= 30 && plain(name) && plain(host).includes(plain(name)) ? name : host;
}

/** What every offer of a website that has not joined has in common. */
const fromWebsite = (site: Glance, seller: string, source: string) => ({
  kind: "website" as const,
  seller,
  domain: site.host,
  shipping: null,
  tax: null,
  total: null,
  stock: "unknown" as const,
  source,
  checkedAt: site.readAt,
  sponsored: sponsored(site.host),
  handoff: source,
});

type PublicOffer = { offer: VoisOffer; candidate: Candidate };

/** The offers of a page that the search found, by price, amount and period. Whether they are the right thing comes later. */
function publicOffers(site: Glance, need: VoisNeed, page: string): PublicOffer[] {
  const seller = sellerName(site.name, site.host);
  return site.offers.flatMap((offer) => {
    const observed = offer.observed;
    if (!observed || observed.availability.state === "out_of_stock") return [];
    const { price } = observed;
    const startsAt = price.priceType === "from";
    const amount = startsAt ? price.minAmount : price.priceType === "fixed" ? price.amount : undefined;
    // Zero is a trial, or a page that was read wrong. Neither says what the service costs.
    if (!amount || amount.amount <= 0 || otherPeriod(need, price.billingUnit)) return [];
    const packGrams = gramsIn(offer.title) ?? gramsIn(observed.description);
    const quantity = packs(need, packGrams);
    const source = https(offer.sourceUrl);
    if (!quantity || !source) return [];
    const items = quantity * amount.amount;
    if (!within(need, amount.currency, items)) return [];
    return [
      {
        offer: {
          ...fromWebsite(site, seller, source),
          title: offer.title,
          quantity,
          packGrams,
          currency: amount.currency,
          period: price.billingUnit,
          ...(startsAt ? { startsAt } : {}),
          items,
          stock: observed.availability.state === "in_stock" ? ("listed" as const) : ("unknown" as const),
        },
        candidate: { seller, page, offer: offer.title, text: observed.description.slice(0, 200) },
      },
    ];
  });
}

async function thatFit(need: VoisNeed, found: PublicOffer[]): Promise<VoisOffer[]> {
  const fits = found.length
    ? await voisModel()?.judge.offers(
        need,
        found.map(({ candidate }) => candidate),
      )
    : undefined;
  return found
    .filter(({ candidate }, index) => (fits ? fits.includes(index) : matches(need, `${candidate.offer} ${candidate.text}`)))
    .map(({ offer }) => offer);
}

/** Prices that stand only in the text of a page. The model points at them, and each is checked against that text. */
async function plansInText(site: Glance, need: VoisNeed): Promise<VoisOffer[]> {
  const passages = site.passages ?? [];
  // A price for a weight needs a pack that is certain.
  if (!passages.length || need.grams) return [];
  const seller = sellerName(site.name, site.host);
  const plans = (await voisModel()?.judge.plans(need, seller, passages)) ?? [];
  return plans.flatMap((plan) => {
    for (const { url, text } of passages) {
      const checked = checkedPlan(text, plan, seller);
      const source = https(url);
      if (!checked || !source) continue;
      const quantity = need.pieces ?? 1;
      const items = quantity * checked.amount;
      if (otherPeriod(need, checked.period) || !within(need, checked.currency, items)) return [];
      return [
        {
          ...fromWebsite(site, seller, source),
          title: checked.title,
          quantity,
          packGrams: null,
          currency: checked.currency,
          period: checked.period,
          ...(checked.startsAt ? { startsAt: true as const } : {}),
          items,
        },
      ];
    }
    return [];
  });
}

/** The best first. A buyer who wants several gets one offer of each seller. */
function best(offers: VoisOffer[], need: VoisNeed) {
  const group = need.budget?.currency ?? offers[0]?.currency;
  const sorted = offers.toSorted((a, b) => {
    const stock = (offer: VoisOffer) => (offer.stock === "confirmed" ? 2 : offer.stock === "listed" ? 1 : 0);
    return (
      Number(b.kind === "catalog") - Number(a.kind === "catalog") ||
      // Amounts only compare within one currency.
      Number(b.currency === group) - Number(a.currency === group) ||
      a.currency.localeCompare(b.currency) ||
      stock(b) - stock(a) ||
      Number(b.total !== null) - Number(a.total !== null) ||
      (a.total ?? a.items) - (b.total ?? b.items) ||
      a.domain.localeCompare(b.domain) ||
      a.title.localeCompare(b.title)
    );
  });
  const first = sorted.filter((offer, index) => sorted.findIndex(({ domain }) => domain === offer.domain) === index);
  if (need.count) return first.slice(0, Math.min(need.count, MAX_OFFERS));
  return [...first, ...sorted.filter((offer) => !first.includes(offer) && offer.currency === group)].slice(0, 3);
}

/** A buyer waits this long for more sellers when there is one already, and this long for the first one. */
const MORE_MS = 20_000;
const FIRST_MS = 35_000;
/** One more than are read at once, because each is also judged. */
const LANES = 4;

/** Works through the list until enough is found or the time is over. What still runs goes on, and the next buyer gets it at once. */
async function gather<T>(work: Array<() => Promise<T[]>>, enough: (found: T[]) => boolean): Promise<{ found: T[]; read: number }> {
  const found: T[] = [];
  let read = 0;
  let next = 0;
  let over = false;
  let late = false;
  const { promise, resolve } = Promise.withResolvers<void>();
  const end = () => {
    over = true;
    resolve();
  };
  const more = setTimeout(() => {
    late = true;
    if (found.length) end();
  }, MORE_MS);
  const first = setTimeout(end, FIRST_MS);
  const lane = async () => {
    while (next < work.length && !over) {
      const job = work[next++];
      try {
        const result = await job();
        if (over) return;
        read += 1;
        found.push(...result);
      } catch {
        /* another website may do better */
      }
      if (enough(found) || (late && found.length)) return end();
    }
  };
  void Promise.all(Array.from({ length: LANES }, lane)).then(end);
  await promise;
  clearTimeout(more);
  clearTimeout(first);
  return { found, read };
}

const DOMAIN = /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/;
const bareHost = (domain: string) => domain.replace(/^www\./, "");

/** Looks at sellers that joined first, then at public pages. Callers count how often one buyer may ask. */
export async function findOffers(need: VoisNeed, client: string): Promise<VoisResult> {
  const { siteTools } = getPlatform();
  if (!need.product) return { need, offers: [], web: "ok" };
  const live = await getSellers().live();
  const sellers = sellersByWords([need.product, ...(need.alsoCalled ?? [])].join(" "), live).slice(0, 5);
  const listed = sellers.flatMap((seller) =>
    seller.approved().offers.flatMap((offer) => {
      const amount = offer.price.amount;
      const quantity = packs(need, gramsIn(offer.title) ?? gramsIn(offer.description));
      if (
        !seller.key ||
        seller.quotesPaused ||
        !isDirectlyPriced(offer) ||
        !amount ||
        !quantity ||
        quantity > 1000 ||
        otherPeriod(need, offer.price.billingUnit) ||
        !within(need, amount.currency, quantity * amount.amount)
      )
        return [];
      return [{ seller, offer, quantity }];
    }),
  );
  const choices = (await offersThatFit(need, listed.slice(0, 40), voisModel()?.judge.offers)).slice(0, 8);
  const catalog = await Promise.allSettled(choices.map(({ seller, offer, quantity }) => checkedOffer(seller, offer, quantity, need.city)));
  const ready = catalog.flatMap((result) =>
    result.status === "fulfilled" &&
    result.value &&
    within(need, result.value.currency, result.value.quote?.totals.total.amount ?? result.value.items)
      ? [result.value]
      : [],
  );
  const sellersReady = new Set(ready.map(({ domain }) => domain));
  if (ready.length && sellersReady.size >= Math.min(need.count ?? 1, MAX_OFFERS)) return { need, offers: best(ready, need), web: "ok" };

  // The words of the buyer find local sellers, and the English ones the others.
  const names = [...new Set([need.alsoCalled?.[0] ?? need.product, need.product])];
  const searches = await Promise.all(names.map((text) => getSellerSearch()({ text, client })));
  const ranked = searches
    .flatMap((search) => [
      ...search.websites.map((page, rank) => ({ ...page, rank })),
      // Sellers write articles too. The prices in one can belong to others, so only the website itself is read, and last.
      ...(search.kind === "need" ? search.articles : []).map((page, rank) => ({
        ...page,
        url: new URL(page.url).origin,
        rank: rank + 100,
      })),
    ])
    .sort((a, b) => a.rank - b.rank);
  const known = ranked.filter(
    (page, index) => !sellersReady.has(page.host) && ranked.findIndex(({ host }) => host === page.host) === index,
  );
  // Reading takes seconds, so it is not spent on websites that only share a word with the need.
  const judged = await voisModel()?.judge.websites(
    need,
    known.map(({ url, title }) => ({ url, title })),
  );
  const picked = judged ? judged.picks.flatMap((index) => known[index] ?? []) : known;
  // The model may know a seller that the search missed. It only gives the address: the price comes from the website.
  const skip = new Set([...live.map(({ domain }) => bareHost(domain)), ...picked.map(({ host }) => host)]);
  const added = (judged?.others ?? []).flatMap((name) => {
    const host = bareHost(name.trim().toLowerCase());
    if (!DOMAIN.test(host) || skip.has(host)) return [];
    skip.add(host);
    return [{ host, url: `https://${host}/`, title: `${host}, a seller of ${need.alsoCalled?.[0] ?? need.product}` }];
  });
  // In turns, because the search knows local sellers and the model knows large ones.
  const pages = Array.from({ length: Math.max(picked.length, added.length) }, (_, index) => [picked[index], added[index]])
    .flat()
    .filter((page) => page !== undefined)
    .slice(0, 14);
  // Prices that were read in the last days count, and the card says when. The seller is asked again before a checkout.
  const wanted = Math.min(need.count ?? 3, MAX_OFFERS) - sellersReady.size;
  let limited = false;
  const { found, read } = await gather(
    pages.map(({ url, title }) => async () => {
      const site = await siteTools.glances.read({ url, client, observed: true }).catch((error: unknown) => {
        // A full server is not the doing of this buyer.
        if (error instanceof XvoisError && error.code === "RATE_LIMITED" && !error.details.busy) limited = true;
        throw error;
      });
      const clear = await thatFit(need, publicOffers(site, need, `${title} ${url}`.slice(0, 200)));
      return clear.length ? clear : plansInText(site, need);
    }),
    (some) => new Set(some.map(({ domain }) => domain)).size >= wanted,
  );
  const offers = best([...ready, ...found], need);
  const searched = searches.some((search) => search.kind !== "need" || search.web === "searched");
  if (offers.length || (searched && (pages.length === 0 || read > 0))) return { need, offers, web: "ok" };
  const noSearch = searches.some((search) => search.kind === "need" && search.web === "limited");
  return { need, offers, web: limited || (noSearch && read === 0) ? "limited" : "unavailable" };
}

const SAY = {
  en: {
    ask: "What product or service are you looking for?",
    nothing:
      "I looked at the sellers here and on the web, but found no price that I could check and that fits. Try another budget, or tell me more about what you need.",
    unavailable: "No catalog offer matched. Web search could not provide results I could check right now.",
    limited:
      "There were many searches from your connection, so I cannot look at more websites right now. Please try again within the hour.",
    noOffer: "There is no offer on the screen yet. What are you looking for?",
    checkout: "Please check it and continue on the screen. Nothing is ordered yet.",
    unsure: "I only give prices that come from a seller. What should I look for?",
  },
  id: {
    ask: "Barang atau layanan apa yang Anda cari?",
    nothing:
      "Saya sudah mencari di penjual terdaftar dan di web, tetapi belum menemukan harga yang bisa saya pastikan dan cocok. Coba ubah anggarannya, atau ceritakan kebutuhan Anda lebih rinci.",
    unavailable: "Belum ada hasil katalog yang cocok. Pencarian web belum memberi hasil yang bisa dicek sekarang.",
    limited:
      "Sudah banyak pencarian dari koneksi Anda, jadi saya belum bisa membuka situs lain sekarang. Coba lagi paling lama satu jam lagi.",
    noOffer: "Belum ada penawaran di layar. Apa yang Anda cari?",
    checkout: "Silakan cek dan lanjutkan di layar. Belum ada yang dipesan.",
    unsure: "Saya hanya menyebut harga yang berasal dari penjual. Apa yang perlu saya carikan?",
  },
};

/** Reads a sentence with fixed rules. Without a model, a reply to our own question completes the sentence before it. */
function ruledNeed({ message, language, earlier }: VoisHeard): { need: VoisNeed; asked: boolean } {
  const asked = earlier.at(-1)?.author === "vois" && [SAY.en.ask, SAY.id.ask].includes(earlier.at(-1)?.text ?? "");
  const before = asked ? earlier.findLast(({ author }) => author === "buyer")?.text : undefined;
  return { need: understandVois(before ? `${before} ${message}`.slice(0, 600) : message, language), asked };
}

function neededFrom(turn: VoisTurn): VoisNeed | undefined {
  if (!turn.search) return undefined;
  // People rarely name the currency of their own country.
  const budget_currency = turn.search.budget_currency ?? (turn.language === "id" ? "IDR" : "USD");
  return needFrom({ ...turn.search, budget_currency });
}

/** Turns what the buyer said into the next step. A model may read the sentence, but offers and prices only come from `find`. */
export async function answerVois(
  heard: VoisHeard,
  options: { chat?: (heard: VoisHeard) => Promise<VoisTurn | undefined>; find: (need: VoisNeed) => Promise<VoisResult> },
): Promise<VoisAnswer> {
  const turn = await options.chat?.(heard);
  const language: VoisLanguage = turn?.language ?? voisLanguage(heard.message, heard.language);
  const words = SAY[language];

  if (turn?.action === "choose" || turn?.action === "checkout") {
    if (heard.shown.length === 0) return { language, say: words.noOffer };
    if (turn.action === "checkout") return { language, say: words.checkout, checkout: true };
    const chosen = turn.number ? heard.shown[turn.number - 1] : undefined;
    return turn.number && chosen ? { language, say: chosen, choose: turn.number } : { language, say: words.ask };
  }
  if (turn?.action === "talk") {
    if (!turn.say) return { language, say: words.ask };
    return { language, say: inventsNumbers(turn.say, heard) ? words.unsure : turn.say };
  }

  const understood = turn && neededFrom(turn);
  const { need, asked } = understood ? { need: understood, asked: false } : ruledNeed({ ...heard, language });
  if (!need.product && !asked) return { language, say: words.ask };
  const result = await options.find(need);
  const [offer] = result.offers;
  if (offer) return { language, say: spokenOffers(result, language), result };
  return { language, say: { ok: words.nothing, unavailable: words.unavailable, limited: words.limited }[result.web], result };
}

const HOUR_MS = 60 * 60_000;

export function voisShop(request: Request) {
  const { api, store } = getPlatform();
  return api.open({ body: BUYER }, async ({ body, client }): Promise<VoisAnswer> => {
    const message = "Try Vois again later.";
    await countUse(store, Date.now(), [{ key: `vois-turn:${clientKey(client)}`, max: 60, windowMs: HOUR_MS, message }]);
    const chat = voisModel()?.read;
    return answerVois(body, {
      ...(chat ? { chat } : {}),
      find: async (need) => {
        await countUse(store, Date.now(), [{ key: `vois:${clientKey(client)}`, max: 30, windowMs: HOUR_MS, message }]);
        return findOffers(need, client);
      },
    });
  })(request);
}

export function voisCheckout(request: Request) {
  const { api } = getPlatform();
  return api.signedIn({ body: CHECKOUT }, async ({ body }) => {
    const seller = await getSellers().find(body.seller, { fresh: true });
    const offer = seller?.approved().offers.find(({ id }) => id === body.offer);
    if (!seller || !isLive(seller) || !offer) throw new XvoisError("NOT_FOUND", "This offer is no longer available.");
    const current = await checkedOffer(seller, offer, body.quantity, body.city).catch(() => undefined);
    if (!current) throw new XvoisError("CONFLICT", "The seller could not confirm the current offer. Search again before continuing.");
    return { offer: current };
  })(request);
}
