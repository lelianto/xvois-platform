import { XvoisError, assertUrlAllowed, type UrlPolicyOptions } from "@xvois/shared";
import { Marked } from "marked";
import { type FetchedPage, type FetchLike, safeFetchHtml, type SafeFetchOptions } from "./fetch.js";
import { createRobotsPolicy, fetchRobotsPolicy } from "./robots.js";
import { fetchSitemapSeeds } from "./sitemap.js";

export interface CrawlOptions extends UrlPolicyOptions {
  fetchImpl?: FetchLike;
  maxPages?: number;
  maxDepth?: number;
  timeoutMs?: number;
  /** Defaults to true. When true, URLs disallowed by robots.txt are not fetched. */
  respectRobots?: boolean;
}

export interface PageSnapshot {
  url: string;
  status: number;
  contentType: string;
  html: string;
  fetchedAt: string;
  depth: number;
}

export interface CrawlRobotsSummary {
  present: boolean;
  disallowed: string[];
  sitemaps: string[];
}

export interface CrawlResult {
  startUrl: string;
  snapshots: PageSnapshot[];
  skipped: Array<{ url: string; reason: string }>;
  robots: CrawlRobotsSummary;
  startedAt: string;
  finishedAt: string;
}

const MARKDOWN_TYPE = "text/markdown";
const MARKDOWN_PRICING_PATH = /(?:^|\/)(?:prices?|pricing|plans?|harga|tarif)\.md$/i;
/** The page with prices, at the top of a website. It must not wait behind the other pages. */
export const PRICING_PATH = /^\/(?:prices?|pricing|plans?|harga|tarif)\/?$/i;
/** The same below a language or a product. After one page with prices these come last, because there can be dozens of languages. */
const NESTED_PRICING_PATH = /^\/[^/]+\/(?:prices?|pricing|plans?|harga|tarif)\/?$/i;
const markdown = new Marked({
  gfm: true,
  renderer: {
    html: () => "",
    image: () => "",
    code: () => "",
    link({ tokens }) {
      return this.parser.parseInline(tokens);
    },
  },
});

/** Reads a web page, or a Markdown page as HTML. */
export async function fetchPage(url: string, options: SafeFetchOptions = {}): Promise<FetchedPage> {
  const page = await safeFetchHtml(url, { ...options, allowedContentTypes: ["text/html", "application/xhtml+xml", MARKDOWN_TYPE] });
  return page.contentType === MARKDOWN_TYPE ? { ...page, body: markdown.parse(page.body, { async: false }) } : page;
}

function normalizeUrl(raw: string, base: string): string | undefined {
  try {
    const url = new URL(raw, base);
    url.hash = "";
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    url.search = "";
    return url.toString();
  } catch {
    return undefined;
  }
}

function extractLinks(html: string, baseUrl: string): string[] {
  const links: string[] = [];
  const pattern = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  let match = pattern.exec(html);
  while (match) {
    const href = match[1] ?? match[2] ?? "";
    const resolved = normalizeUrl(href, baseUrl);
    if (resolved) links.push(resolved);
    match = pattern.exec(html);
  }
  return links;
}

/**
 * Small, bounded breadth-first crawler. It follows only links on the same origin,
 * honours robots.txt, and checks every URL with the SSRF guard before fetch.
 */
export async function crawlSite(startUrl: string, options: CrawlOptions = {}): Promise<CrawlResult> {
  const maxPages = options.maxPages ?? 5;
  const maxDepth = options.maxDepth ?? 2;
  const startedAt = new Date().toISOString();
  await assertUrlAllowed(startUrl, options, options.resolver);
  const origin = new URL(startUrl).origin;

  const robots = options.respectRobots === false ? createRobotsPolicy(undefined) : await fetchRobotsPolicy(origin, options);

  const queue: Array<{ url: string; depth: number }> = [{ url: startUrl, depth: 0 }];
  const seen = new Set<string>([startUrl]);
  const snapshots: PageSnapshot[] = [];
  const skipped: Array<{ url: string; reason: string }> = [];

  const sitemapSeeds = await fetchSitemapSeeds(
    origin,
    robots.sitemaps,
    {
      fetchImpl: options.fetchImpl,
      resolver: options.resolver,
      allowLoopback: options.allowLoopback,
      timeoutMs: options.timeoutMs,
    },
    Math.max(maxPages * 2, 20),
  );
  for (const seed of sitemapSeeds) {
    const normalized = normalizeUrl(seed, startUrl);
    if (!normalized || seen.has(normalized) || new URL(normalized).origin !== origin) continue;
    seen.add(normalized);
    queue.push({ url: normalized, depth: 1 });
  }

  /** What the website answered when the first page failed. */
  let refusedWith: unknown;
  let pricingRead = false;
  const find = (pattern: RegExp, matches = true) => queue.findIndex(({ url }) => pattern.test(new URL(url).pathname) === matches);
  while (queue.length > 0 && snapshots.length < maxPages) {
    let pricing = snapshots.length > 0 ? find(PRICING_PATH) : -1;
    if (pricing < 0 && snapshots.length > 0 && !pricingRead) pricing = find(NESTED_PRICING_PATH);
    const position = pricing >= 0 || !pricingRead ? pricing : find(NESTED_PRICING_PATH, false);
    const [next] = queue.splice(Math.max(position, 0), 1);
    if (!next) break;
    if (!robots.isAllowed(next.url)) {
      skipped.push({ url: next.url, reason: "ROBOTS_DISALLOWED" });
      continue;
    }
    try {
      const page = await fetchPage(next.url, options);
      if (pricing >= 0) pricingRead = true;
      snapshots.push({
        url: page.url,
        status: page.status,
        contentType: page.contentType,
        html: page.body,
        fetchedAt: new Date().toISOString(),
        depth: next.depth,
      });
      if (page.contentType !== MARKDOWN_TYPE && next.depth < maxDepth) {
        const priority: typeof queue = [];
        for (const link of extractLinks(page.body, page.url)) {
          if (seen.has(link) || new URL(link).origin !== origin) continue;
          seen.add(link);
          const discovered = { url: link, depth: next.depth + 1 };
          if (MARKDOWN_PRICING_PATH.test(new URL(link).pathname)) priority.push(discovered);
          else queue.push(discovered);
        }
        queue.unshift(...priority);
      }
    } catch (error) {
      const reason = error instanceof XvoisError ? error.code : "FETCH_FAILED";
      if (error instanceof XvoisError && skipped.length === 0) refusedWith = error.details.status;
      skipped.push({ url: next.url, reason });
    }
  }

  if (snapshots.length === 0) {
    const firstSkipped = skipped[0];
    if (firstSkipped?.reason === "ROBOTS_DISALLOWED") {
      throw new XvoisError("BLOCKED_BY_ROBOTS", `robots.txt disallows ${startUrl}`);
    }
    throw new XvoisError(
      "FETCH_FAILED",
      `Could not fetch any page from ${startUrl}${firstSkipped ? ` (${firstSkipped.reason})` : ""}`,
      refusedWith === undefined ? {} : { status: refusedWith },
    );
  }

  return {
    startUrl,
    snapshots,
    skipped,
    robots: { present: robots.present, disallowed: robots.disallowed, sitemaps: robots.sitemaps },
    startedAt,
    finishedAt: new Date().toISOString(),
  };
}
