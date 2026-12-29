import { createHash } from "node:crypto";
import type { PriceRate } from "@xvois/compiler";
import { describeOffer } from "@xvois/runtime";
import { XvoisError, type XvoisErrorCode } from "@xvois/shared";
import type { Store } from "@xvois/store";
import { parseVerifiableSite, registrableDomain } from "@xvois/trust";
import type { Glance } from "./contract.js";
import { clientKey, countUse, DAY_MS, type Places, randomId, timedId } from "./limits.js";
import { readDomain } from "./names.js";
import { HOLDS, type Hold, offerItem } from "./site-record.js";
import type { WebsiteReader } from "./website-reader.js";

/** Websites that XVOIS leaves out of the search, because their owner asked for it. */
export const HIDDEN = "search_hidden";
type Hidden = { domain: string; hidden: boolean; reason: string; at: string };

/** What was read, so the next buyer gets it at once. The id starts with the time until which it counts. */
export const GLANCES = "site_glances";
type Outcome = { glance: Glance } | { problem: { code: XvoisErrorCode; message: string } };
type GlanceRecord = {
  /** Fingerprint of the page that was asked for. */
  address: string;
  /** The domain that was asked for, and the one that answered. */
  from: string;
  to: string;
  outcome: Outcome;
};

const HOUR_MS = 3_600_000;
/** Prices of plans seldom change within a week, and buyers see when they were read. */
const PRICES_KEPT_MS = 7 * DAY_MS;
/** A website that refused, or showed no price, may do better tomorrow. */
const OTHERS_KEPT_MS = DAY_MS;
/** Not for a day: a busy server of XVOIS looks the same as a slow website, and would hide a good seller until tomorrow. */
const PASSING = new Set<XvoisErrorCode>(["FETCH_TIMEOUT", "FETCH_FAILED"]);
const PASSING_KEPT_MS = 10 * 60_000;
/** These say something about XVOIS and not about the website. */
const NOT_KEPT = new Set<XvoisErrorCode>(["RATE_LIMITED", "NOT_FOUND"]);
const MAX_OFFERS = 3;
/** For those who ask for `observed`: free plans often come first, and the price of the service after them. */
const MAX_OBSERVED = 10;
const AMOUNT = /(?:[$€£]|\b(?:USD|EUR|GBP|IDR|Rp)\b\.?)\s?\d|\d\s?(?:USD|EUR|GBP|IDR)\b/g;
const PASSAGE = { before: 220, after: 160, max: 3_000, pages: 2 };

/** The parts of a page around its amounts. Empty when it names none. */
function passageOf(text: string): string {
  const parts: Array<[number, number]> = [];
  for (const { index } of text.matchAll(AMOUNT)) {
    const last = parts.at(-1);
    const start = Math.max(0, index - PASSAGE.before);
    if (last && start <= last[1]) last[1] = index + PASSAGE.after;
    else parts.push([start, index + PASSAGE.after]);
  }
  return parts
    .map(([start, end]) => text.slice(start, end))
    .join("\n…\n")
    .slice(0, PASSAGE.max);
}

/** "from IDR 70,000 per dudukan". The tax is left out here as it is for every other price. */
const rateText = ({ price, per }: PriceRate) => {
  const plain = { ...price, billingUnit: "once" as const, fees: [], tax: { treatment: "included" as const } };
  return `${describeOffer({ title: "", price: plain }).replace(/^: /, "")} per ${per.join(" per ")}`;
};

const amountOf = ({ amount, minAmount }: PriceRate["price"]) => JSON.stringify(amount ?? minAmount);
const nameOf = (title: string) => title.trim().toLowerCase();

/** One price stands on several pages of a website. It is kept once, and stays the lowest one if any page says so. */
function withoutRepeats(rates: readonly PriceRate[]): PriceRate[] {
  const kept = new Map<string, PriceRate>();
  for (const rate of rates) {
    const key = JSON.stringify([nameOf(rate.title), rate.per, amountOf(rate.price)]);
    const earlier = kept.get(key);
    kept.set(key, earlier && rate.price.priceType === "from" ? { ...earlier, price: rate.price } : (earlier ?? rate));
  }
  return [...kept.values()];
}

/** One owner has all of it, or the host itself when there is no such part. */
const siteOf = (host: string) => registrableDomain(host) ?? host;

export interface Glances {
  /**
   * The prices on a few public pages of a website: as they were read in the last days, or read now with `fresh`.
   * `observed` comes with a fresh reading, or when it is asked for.
   */
  read(input: { url: string; client: string; fresh?: boolean; observed?: boolean }): Promise<Glance>;
  /** Those of the hosts that the search may show. */
  shown(hosts: readonly string[]): Promise<Set<string>>;
  /** Also removes what was read. Only for the operator: the caller checks who asks. Counts for every subdomain too. */
  hide(input: { domain: string; hidden: boolean; reason: string }): Promise<{ domain: string; hidden: boolean }>;
}

export function createGlances(options: {
  store: Store;
  /** Reads less than the one for owners, because a buyer waits for several websites. */
  reader: WebsiteReader;
  places: Places;
  allowLoopback: boolean;
  now: () => number;
}): Glances {
  const { store, reader, places, allowLoopback, now } = options;
  /** Being read now, so buyers who ask at the same time wait for one reading. */
  const running = new Map<string, Promise<Outcome>>();

  async function isShown(host: string): Promise<boolean> {
    const labels = host.split(".");
    // `shop.example` also stands for `www.shop.example`.
    const names = labels.length === 1 ? [host] : labels.slice(0, -1).map((_, index) => labels.slice(index).join("."));
    const found = await Promise.all(
      names.map(async (name) => {
        const [hidden, hold] = await Promise.all([store.get<Hidden>(HIDDEN, name), store.get<Hold>(HOLDS, name)]);
        return hidden?.hidden === true || hold?.action === "stop";
      }),
    );
    return !found.includes(true);
  }

  async function mustBeShown(host: string): Promise<void> {
    if (!(await isShown(host))) throw new XvoisError("NOT_FOUND", "XVOIS does not show this website.");
  }

  async function look(origin: string, path: string): Promise<Glance> {
    const content = await places.run(() => reader.read(`${origin}/`, { rates: true, ...(path === "/" ? {} : { pricingPath: path }) }));
    const { hostname } = new URL(content.siteUrl);
    const first = new URL(path, content.siteUrl).href;
    const firstPage = (url: string) => (url === first ? 0 : 1);
    const rates = withoutRepeats([...(content.rates ?? [])].sort((a, b) => firstPage(a.url) - firstPage(b.url)));
    // The data of a page often gives the number alone, while the page says that it is for each seat.
    const exact = new Set(rates.map(({ title, price }) => `${nameOf(title)} ${amountOf(price)}`));
    // "Price on request" can also mean that the reader did not understand the page. Nobody checked it, so it is not said here.
    const priced = content.offers.filter(
      ({ title, price }) => price.priceType !== "quote_only" && !exact.has(`${nameOf(title)} ${amountOf(price)}`),
    );
    const found = [
      ...priced.map((offer) => {
        const { title, price, sourceUrl } = offerItem(offer, content.pages);
        const { description, availability, terms } = offer;
        return { title, price, sourceUrl, observed: { description, price: offer.price, availability, terms } };
      }),
      ...rates.map((rate) => ({ title: rate.title, price: rateText(rate), sourceUrl: rate.url })),
    ];
    const offers = found.sort((a, b) => firstPage(a.sourceUrl) - firstPage(b.sourceUrl));
    const passages = content.pages
      .map(({ url, text }) => ({
        url,
        text: passageOf(text),
        first: firstPage(url),
        priced: /pric|harga|tarif|plan|paket/i.test(url) ? 0 : 1,
      }))
      .filter(({ text }) => text)
      .sort((a, b) => a.priced - b.priced || a.first - b.first)
      .slice(0, PASSAGE.pages)
      .map(({ url, text }) => ({ url, text }));
    return {
      host: hostname.replace(/^www\./, ""),
      url: content.siteUrl,
      name: content.name,
      readAt: content.readAt,
      offers: offers.slice(0, MAX_OBSERVED),
      ...(passages.length ? { passages } : {}),
    };
  }

  async function recorded(address: string): Promise<Outcome | undefined> {
    const found = await store.list<GlanceRecord>(GLANCES, { where: { field: "address", value: address }, limit: 20 });
    const last = found.at(-1);
    if (!last || last.id < timedId(now() + 1, "")) return undefined;
    const { outcome } = last.data;
    // Earlier versions kept these for a day.
    const passing = "problem" in outcome && PASSING.has(outcome.problem.code);
    return passing && last.id >= timedId(now() + PASSING_KEPT_MS + 1, "") ? undefined : outcome;
  }

  async function readNow(address: string, origin: string, path: string): Promise<Outcome> {
    let outcome: Outcome;
    try {
      outcome = { glance: await look(origin, path) };
    } catch (error) {
      if (!(error instanceof XvoisError) || NOT_KEPT.has(error.code)) throw error;
      outcome = { problem: { code: error.code, message: error.message } };
    }
    const from = siteOf(new URL(origin).hostname);
    const to = "glance" in outcome ? siteOf(new URL(outcome.glance.url).hostname) : from;
    const priced = "glance" in outcome && outcome.glance.offers.length > 0;
    const passing = "problem" in outcome && PASSING.has(outcome.problem.code);
    const until = now() + (priced ? PRICES_KEPT_MS : passing ? PASSING_KEPT_MS : OTHERS_KEPT_MS);
    const record: GlanceRecord = { address, from, to, outcome };
    await store.transaction(async (tx) => tx.set(GLANCES, timedId(until, randomId()), record));
    return outcome;
  }

  /** Forgets what was read from a domain and its subdomains, under every address that led there. */
  async function forget(domain: string): Promise<void> {
    const covers = (host: string) => host === domain || host.endsWith(`.${domain}`);
    for (const field of ["from", "to"]) {
      for (let after = ""; ; ) {
        const where = { field, value: siteOf(domain) };
        const found = await store.list<GlanceRecord>(GLANCES, { where, limit: 500, ...(after ? { after } : {}) });
        for (const { id, data } of found) {
          const hosts = [data.from, data.to, ...("glance" in data.outcome ? [data.outcome.glance.host] : [])];
          if (hosts.some(covers)) await store.transaction(async (tx) => tx.delete(GLANCES, id));
        }
        if (found.length < 500) break;
        after = found.at(-1)?.id ?? "";
      }
    }
  }

  return {
    shown: async (hosts) => {
      const names = [...new Set(hosts)];
      const allowed = await Promise.all(names.map(isShown));
      return new Set(names.filter((_, index) => allowed[index]));
    },
    async hide({ domain: input, hidden, reason }) {
      const domain = readDomain(input, { allowLoopback })?.domain;
      if (!domain) throw new XvoisError("INVALID_URL", "This is not the domain of a website.");
      const entry: Hidden = { domain, hidden, reason, at: new Date(now()).toISOString() };
      await store.transaction(async (tx) => tx.set(HIDDEN, domain, entry));
      if (hidden) await forget(domain);
      return { domain, hidden };
    },
    async read({ url, client, fresh, observed }) {
      const text = url.trim();
      const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
      if (!URL.canParse(full)) throw new XvoisError("INVALID_URL", "Enter a website address, for example shop.com.");
      const { origin, host } = parseVerifiableSite(full, { allowLoopback });
      // Without the part behind `?`, which can hold something private.
      const { pathname } = new URL(full);
      await mustBeShown(host);

      const address = createHash("sha256").update(`${origin}${pathname}`).digest("hex");
      let outcome = await (running.get(address) ?? (fresh ? undefined : recorded(address)));
      if (!outcome) {
        const slow = "You looked at many websites. Try again later.";
        const who = clientKey(client);
        await countUse(store, now(), [
          // One request to Vois reads up to 14 websites, so a buyer can ask it often enough to compare.
          { key: `glance hour ${who}`, max: 240, windowMs: HOUR_MS, message: slow },
          { key: `glance day ${who}`, max: 600, windowMs: DAY_MS, message: slow },
          { key: "glance all", max: 3_000, windowMs: DAY_MS, message: "XVOIS has read many websites today. Try again tomorrow." },
        ]);
        // Somebody else may have started to read it while this one was counted.
        let reading = running.get(address);
        if (!reading) {
          reading = readNow(address, origin, pathname).finally(() => running.delete(address));
          running.set(address, reading);
        }
        outcome = await reading;
      }
      if ("problem" in outcome) throw new XvoisError(outcome.problem.code, outcome.problem.message);
      // The website may have sent the reader on to another address.
      await mustBeShown(new URL(outcome.glance.url).hostname);
      if (observed) return outcome.glance;
      const { passages: _, ...glance } = outcome.glance;
      const offers = glance.offers.slice(0, MAX_OFFERS);
      return { ...glance, offers: fresh ? offers : offers.map(({ title, price, sourceUrl }) => ({ title, price, sourceUrl })) };
    },
  };
}
