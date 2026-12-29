import { lookup } from "node:dns/promises";
import {
  crawlSite,
  createRobotsPolicy,
  PRICING_PATH,
  extractPage,
  fetchPage,
  fetchRobotsPolicy,
  readAnnualPriceEvidence,
  readPriceRates,
  type SafeFetchOptions,
  type CrawlResult,
  type FetchLike,
  type PageSnapshot,
} from "@xvois/compiler";
import { XvoisError, type DnsResolver } from "@xvois/shared";
import { parseVerifiableSite } from "@xvois/trust";
import { readContent } from "./compile.js";
import type { SiteContent } from "./content-store.js";
import { findBuyLinks } from "./found-links.js";
import { hasMixedScripts, shortName } from "./names.js";

export interface WebsiteReader {
  /**
   * Reads the public pages of one website, starting at its home page. `needed` are pages with an approval, which are read
   * also when no link leads to them any more. One that cannot be read right now is taken over from `earlier`. `rates` also
   * reads prices that no offer can hold.
   */
  read(
    siteUrl: string,
    options?: { earlier?: SiteContent; needed?: readonly string[]; pricingPath?: string; rates?: boolean },
  ): Promise<SiteContent>;
}

export interface WebsiteReaderOptions {
  fetchImpl?: FetchLike;
  resolver?: DnsResolver;
  /** Only for local tests. */
  allowLoopback?: boolean;
  now?: () => number;
  maxPages?: number;
  /** For one page. */
  timeoutMs?: number;
  /** After this no new request starts. */
  budgetMs?: number;
  maxRequests?: number;
}

/** Pages of one website that are kept, approved ones included. */
const MAX_PAGES_KEPT = 25;
/** So that one request can carry the approval of all of them: a request body is at most 32 KB. */
const MAX_OFFERS = 100;
const MAX_SKIPPED = 20;
/** Long enough that a shorter time can only come from the page itself, which may say until when a price holds. */
const OFFER_TTL_SECONDS = 400 * 86_400;

const REASONS: Record<string, string> = {
  ROBOTS_DISALLOWED: "The robots.txt of the website asks programs not to read this page.",
  UNSUPPORTED_CONTENT_TYPE: "This is not a web page.",
  RESPONSE_TOO_LARGE: "This page is too large.",
  FETCH_TIMEOUT: "This page took too long to answer.",
  TOO_MANY_REDIRECTS: "This page sends visitors on too many times.",
  BLOCKED_URL: "This page leads to an address that is not public.",
};
/** Pages that are searched for an address to buy: the home page, and the first ones with prices. */
const MAX_LINK_PAGES = 3;
/** The website is there, but it does not answer programs. */
const REFUSALS = new Set<unknown>([401, 403, 429]);
const NO_TEXT = "This page shows its text only after a program runs in the browser, so XVOIS cannot read it.";

const hostOf = (url: string) => new URL(url).hostname;

export function createWebsiteReader(options: WebsiteReaderOptions = {}): WebsiteReader {
  const now = options.now ?? Date.now;
  const { allowLoopback = false, maxPages = 10, budgetMs = 45_000, maxRequests = 60 } = options;
  const resolveHost: DnsResolver =
    options.resolver ?? (async (host) => (await lookup(host, { all: true, verbatim: true })).map(({ address }) => address));

  /** The crawler asks for an address before every request, so this is where one reading runs out of time and requests. */
  function limitedResolver(): DnsResolver {
    const endsAt = performance.now() + budgetMs;
    let left = maxRequests;
    return async (host) => {
      left -= 1;
      if (left < 0 || performance.now() > endsAt) {
        // A page can hold a hundred thousand links. Other requests get their turn between two refusals.
        await new Promise((resolve) => setImmediate(resolve));
        throw new XvoisError("FETCH_TIMEOUT", "Reading this website took too long.");
      }
      return resolveHost(host);
    };
  }

  return {
    async read(siteUrl, { earlier, needed = [], pricingPath, rates = false } = {}) {
      const network = {
        resolver: limitedResolver(),
        allowLoopback,
        timeoutMs: options.timeoutMs ?? 10_000,
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      };
      const crawl = async (start: string): Promise<{ origin: string; home: string; result: CrawlResult }> => {
        parseVerifiableSite(start, { allowLoopback });
        const { origin } = new URL(start);
        const result = await crawlSite(`${origin}/`, { ...network, maxPages, maxDepth: 2 }).catch((error: unknown) => {
          throw explain(error, origin);
        });
        const first = result.snapshots[0];
        return { origin, home: first?.depth === 0 ? new URL(first.url).origin : origin, result };
      };

      let site = await crawl(siteUrl);
      if (site.home !== site.origin) {
        // `shop.example` often sends visitors to `www.shop.example`. That address is the website, so it is read as one.
        site = await crawl(site.home);
        if (site.home !== site.origin) throw new XvoisError("TOO_MANY_REDIRECTS", "This website sends visitors on too many times.");
      }
      const { origin, result } = site;
      const host = hostOf(origin);
      const readAt = new Date(now()).toISOString();
      const snapshots = result.snapshots.filter(({ url }) => hostOf(url) === host);
      const requestedPricing = pricingPath ? new URL(pricingPath, origin) : undefined;
      const pricingUrl = requestedPricing?.origin === origin ? requestedPricing.href : undefined;
      const neededPages = pricingUrl ? [...new Set([...needed, pricingUrl])] : needed;

      const unreadable = new Set<string>();
      const missing = neededPages.filter((url) => hostOf(url) === host && !snapshots.some((snapshot) => snapshot.url === url));
      const robots = missing.length > 0 ? await fetchRobotsPolicy(origin, network) : createRobotsPolicy();
      for (const url of missing) {
        const found = robots.isAllowed(url) ? await readOne(url, network) : "gone";
        if (found === "unreadable") unreadable.add(url);
        else if (found !== "gone") snapshots.push(found);
      }

      const wanted = new Set(neededPages);
      const ordered = [...snapshots.filter(({ url }) => wanted.has(url)), ...snapshots.filter(({ url }) => !wanted.has(url))];
      const kept = new Set(ordered.slice(0, MAX_PAGES_KEPT));
      const read = readContent(
        snapshots.filter((snapshot) => kept.has(snapshot)),
        { now: readAt, offerTtlSeconds: OFFER_TTL_SECONDS, maxOffers: MAX_OFFERS },
      );
      const ids = new Set(read.offers.map(({ id }) => id));
      const title = snapshots[0] ? extractPage(snapshots[0].html, snapshots[0].url).title : undefined;
      const name = shortName(title, host.replace(/^www\./, ""));
      const lookalike = hasMixedScripts(name);
      const priced = new Set(read.offers.map(({ source }) => source.url));
      const forLinks = snapshots.filter(({ url }, index) => index === 0 || priced.has(url) || PRICING_PATH.test(new URL(url).pathname));
      const foundLinks = findBuyLinks(forLinks.slice(0, MAX_LINK_PAGES), parseVerifiableSite(origin, { allowLoopback }).domain);
      const pricing = pricingUrl
        ? snapshots.find(({ url }) => url === pricingUrl)
        : snapshots.find(({ url }) => hostOf(url) === host && PRICING_PATH.test(new URL(url).pathname));
      const pricingSource = pricingUrl ?? pricing?.url;
      return {
        siteUrl: `${origin}/`,
        name: lookalike ? host : name,
        lookalike,
        readAt,
        pages: [...read.pages, ...(earlier?.pages ?? []).filter(({ url }) => unreadable.has(url))],
        offers: [...read.offers, ...(earlier?.offers ?? []).filter(({ id, source }) => unreadable.has(source.url) && !ids.has(id))],
        skipped: [
          ...snapshots.filter(({ url }) => !read.pages.some((page) => page.url === url)).map(({ url }) => ({ url, reason: NO_TEXT })),
          ...result.skipped.map(({ url, reason }) => ({ url, reason: REASONS[reason] ?? "This page could not be read." })),
        ].slice(0, MAX_SKIPPED),
        ...(foundLinks.length > 0 ? { foundLinks } : {}),
        ...(rates ? { rates: [...kept].flatMap(({ html, url }) => readPriceRates(html, url, readAt)).slice(0, MAX_OFFERS) } : {}),
        ...(pricingSource
          ? {
              pricingPage: {
                sourceUrl: pricingSource,
                ...(pricing ? { annual: readAnnualPriceEvidence(pricing.html, pricing.url, readAt).slice(0, 12) } : {}),
              },
            }
          : {}),
      };
    },
  };
}

/** A page that is gone loses its approval. One that only failed to answer keeps it for a while. */
async function readOne(url: string, network: SafeFetchOptions): Promise<PageSnapshot | "gone" | "unreadable"> {
  try {
    const page = await fetchPage(url, network);
    if (page.url !== url) return "gone";
    return { url, status: page.status, contentType: page.contentType, html: page.body, fetchedAt: "", depth: 1 };
  } catch (error) {
    if (!(error instanceof XvoisError)) throw error;
    const { status } = error.details;
    return status === 404 || status === 410 || error.code === "UNSUPPORTED_CONTENT_TYPE" ? "gone" : "unreadable";
  }
}

/** Turns a problem of the crawler into one that the owner of the website understands. */
function explain(error: unknown, origin: string): unknown {
  if (!(error instanceof XvoisError)) return error;
  const { host } = new URL(origin);
  if (error.code === "BLOCKED_BY_ROBOTS") {
    return new XvoisError("BLOCKED_BY_ROBOTS", `The robots.txt of ${host} asks programs not to read it. Allow XVOIS there and try again.`);
  }
  if (error.code === "BLOCKED_URL") return new XvoisError("BLOCKED_URL", `${host} is not a public website.`);
  if (error.code === "FETCH_FAILED" && REFUSALS.has(error.details.status)) {
    return new XvoisError(
      "BLOCKED_BY_WEBSITE",
      `${host} refuses programs that read it. Ask whoever runs the website to let the program "XVOIS-Compiler" in, then try again.`,
    );
  }
  if (error.code === "FETCH_FAILED") {
    return new XvoisError("FETCH_FAILED", `XVOIS could not open ${host}. Check the address, and that the website is online.`);
  }
  return error;
}
