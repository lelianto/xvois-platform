import { XvoisError } from "@xvois/shared";
import type { Store } from "@xvois/store";
import { z } from "zod";
import { logError } from "./log";

/**
 * Finds websites that have not joined. The results are pointers and proof of nothing: a price comes only from reading the
 * website itself. The terms of the engines do not allow keeping results for other buyers, so nothing here remembers them.
 */
export interface FoundPage {
  url: string;
  title: string;
  /** Text of others, written by a website. Show it as text and never follow it. */
  excerpt: string;
}

export interface WebSearchEngine {
  name: string;
  search(query: string): Promise<FoundPage[]>;
}

export interface FoundWebsite extends FoundPage {
  host: string;
  /** The page writes about sellers. Prices on it can belong to somebody else. */
  article: boolean;
}

export type WebSearch = (need: string) => Promise<{ pages: FoundWebsite[]; engine?: string }>;

const USE = "web_search_use";
const MAX_QUERY = 200;
/** Costs no more than ten at Tavily. Parallel takes $1 for 1,000 results above ten, so it gets ten. */
const MAX_RESULTS = { parallel: 10, tavily: 20 };
/** News, videos and social media fill the first places and sell nothing. Subdomains are left out as well. */
const NOT_SELLERS = [
  ...["youtube.com", "instagram.com", "facebook.com", "tiktok.com", "x.com", "wikipedia.org", "medium.com", "quora.com", "scribd.com"],
  ...["detik.com", "kompas.com", "suara.com", "pikiran-rakyat.com", "idntimes.com", "kumparan.com", "tribunnews.com", "liputan6.com"],
  ...["grid.id", "kontan.co.id", "okezone.com", "sindonews.com", "cnnindonesia.com", "tirto.id", "merdeka.com", "viva.co.id", "ac.id"],
  // Lists of the software of others.
  ...["capterra.com", "g2.com", "getapp.com", "softwareadvice.com", "softwaresuggest.com", "trustradius.com"],
];
/** An article about sellers, such as "10 best shops". It can still belong to a seller, so it goes last and stays. */
const YEARLY_LIST = /\b(?:terbaik|best)\b.*\b20\d\d\b/i;
const ARTICLE_TITLE = /^\W*\d+\+? |\b(?:alternatif|alternatives?|rekomendasi|perbandingan|panduan|review|vs|how to|comparison)\b|^cara /i;
const ARTICLE_PATH = /\/(?:blog|artikel|articles?|news|berita[\w-]*|read|posts?|feeds|tips|tutorials?|docs|guides?|explained)(?:\/|$)/i;
const TIMEOUT_MS = 5_000;
const PAUSE_MS = 10 * 60_000;
/** A wrong key, no credit left, or too many requests. The next search would get the same answer. */
const LASTING = new Set<unknown>([401, 402, 429, 432, 433]);

const oneLine = (text: string, max: number) => text.replace(/\s+/g, " ").trim().slice(0, max);

/** An error holds only the status: an answer can repeat what a person typed, and errors are logged. */
async function post<T>(
  name: string,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  schema: z.ZodType<T>,
  fetchImpl: typeof fetch,
): Promise<T> {
  let response: Response;
  let answer: unknown;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      // The key must not travel to another address.
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    answer = response.ok ? await response.json() : await response.body?.cancel();
  } catch {
    throw new XvoisError("FETCH_FAILED", `${name} did not answer.`);
  }
  if (!response.ok) throw new XvoisError("FETCH_FAILED", `${name} answered ${response.status}.`, { status: response.status });
  const parsed = schema.safeParse(answer);
  if (!parsed.success) throw new XvoisError("FETCH_FAILED", `${name} answered in another shape.`);
  return parsed.data;
}

const parallelAnswer = z.object({
  results: z.array(z.object({ url: z.string(), title: z.string().nullish(), excerpts: z.array(z.string()) })),
});

/** `fast` costs $1 for 1,000 searches, `basic` $5. Parallel promises more languages for `basic`. */
export type ParallelMode = "fast" | "basic";

export function createParallelEngine(options: { apiKey: string; mode: ParallelMode; fetchImpl?: typeof fetch }): WebSearchEngine {
  return {
    name: "parallel",
    async search(query) {
      const { results } = await post(
        "Parallel",
        "https://api.parallel.ai/v1/search",
        { "x-api-key": options.apiKey },
        {
          objective: `Find the official websites of businesses that sell this, with their prices: ${query}`,
          search_queries: [query],
          mode: options.mode,
          max_chars_total: 5_000,
          advanced_settings: { max_results: MAX_RESULTS.parallel, source_policy: { exclude_domains: NOT_SELLERS } },
        },
        parallelAnswer,
        options.fetchImpl ?? fetch,
      );
      return results.map(({ url, title, excerpts }) => ({
        url,
        title: oneLine(title ?? "", 200),
        excerpt: oneLine(excerpts.join(" "), 300),
      }));
    },
  };
}

const tavilyAnswer = z.object({ results: z.array(z.object({ url: z.string(), title: z.string(), content: z.string() })) });

export function createTavilyEngine(options: { apiKey: string; fetchImpl?: typeof fetch }): WebSearchEngine {
  return {
    name: "tavily",
    async search(query) {
      const { results } = await post(
        "Tavily",
        "https://api.tavily.com/search",
        { authorization: `Bearer ${options.apiKey}` },
        { query, search_depth: "basic", max_results: MAX_RESULTS.tavily, exclude_domains: NOT_SELLERS },
        tavilyAnswer,
        options.fetchImpl ?? fetch,
      );
      return results.map(({ url, title, content }) => ({ url, title: oneLine(title, 200), excerpt: oneLine(content, 300) }));
    },
  };
}

/** The website of a result, or undefined for an address that no buyer should be sent to. */
function publicHost(address: string): string | undefined {
  if (!URL.canParse(address)) return undefined;
  const { protocol, hostname, username, password } = new URL(address);
  if ((protocol !== "https:" && protocol !== "http:") || username || password) return undefined;
  // A name with a letter in its last part, so no number of a computer and no name of a local network.
  return /\.[a-z][a-z0-9-]*[a-z0-9]$/i.test(hostname) ? hostname.replace(/^www\./, "") : undefined;
}

const isArticle = ({ url, title }: FoundPage) =>
  YEARLY_LIST.test(title) || ARTICLE_TITLE.test(title) || ARTICLE_PATH.test(new URL(url).pathname);

/** Each website once, sellers before articles. Within both, the order of the engine stays. */
function websitesOf(pages: FoundPage[]): FoundWebsite[] {
  const known = pages.flatMap((page) => {
    const host = publicHost(page.url);
    return host ? [{ ...page, host, article: isArticle(page) }] : [];
  });
  const websites = new Map<string, FoundWebsite>();
  for (const page of [...known.filter(({ article }) => !article), ...known.filter(({ article }) => article)]) {
    if (!websites.has(page.host)) websites.set(page.host, page);
  }
  return [...websites.values()];
}

export function createWebSearch(options: {
  /** In the order in which they are tried. */
  engines: ReadonlyArray<{ engine: WebSearchEngine; dailyMax: number }>;
  store: Store;
  now?: () => number;
  onError?: (error: unknown) => void;
}): WebSearch {
  const { engines, store, now = Date.now } = options;
  const onError = options.onError ?? ((error: unknown) => logError("web search failed", error));
  const pausedUntil = new Map<string, number>();

  /** Counted before the call and for all servers together, so a busy moment cannot pass the limit. */
  const take = (name: string, dailyMax: number): Promise<boolean> =>
    store.transaction(async (tx) => {
      const id = `${new Date(now()).toISOString().slice(0, 10)}-${name}`;
      const count = (await tx.get<{ count: number }>(USE, id))?.count ?? 0;
      if (count >= dailyMax) return false;
      tx.set(USE, id, { count: count + 1 });
      return true;
    });

  return async (need) => {
    const query = oneLine(need, MAX_QUERY);
    if (!query) return { pages: [] };
    let failed = false;
    for (const { engine, dailyMax } of engines) {
      if (now() < (pausedUntil.get(engine.name) ?? 0)) {
        failed = true;
        continue;
      }
      if (!(await take(engine.name, dailyMax))) continue;
      try {
        return { pages: websitesOf(await engine.search(query)), engine: engine.name };
      } catch (error) {
        failed = true;
        onError(error);
        if (error instanceof XvoisError && LASTING.has(error.details.status)) pausedUntil.set(engine.name, now() + PAUSE_MS);
      }
    }
    if (failed) throw new XvoisError("FETCH_FAILED", "The web search does not answer right now. Try again later.");
    throw new XvoisError("RATE_LIMITED", "XVOIS has searched the web a lot today. Try again tomorrow.");
  };
}

/** The free allowance of a month, spread over 31 days: 5,000 or 1,000 searches at Parallel, and 1,000 at Tavily. */
const DAILY: Record<ParallelMode | "tavily", number> = { fast: 160, basic: 32, tavily: 32 };

/** Off unless `XVOIS_WEB_SEARCH=true`, because every search uses up a part of the allowance. */
export function webSearchFromEnv(env: NodeJS.ProcessEnv, store: Store): WebSearch | undefined {
  if (env.XVOIS_WEB_SEARCH !== "true") return undefined;
  const mode = env.XVOIS_WEB_SEARCH_MODE || "fast";
  if (mode !== "fast" && mode !== "basic") {
    logError("XVOIS_WEB_SEARCH_MODE must be fast or basic. The web search is off.");
    return undefined;
  }
  const { PARALLEL_API_KEY: parallel, TAVILY_API_KEY: tavily } = env;
  const engines = [
    ...(parallel ? [{ engine: createParallelEngine({ apiKey: parallel, mode }), dailyMax: DAILY[mode] }] : []),
    ...(tavily ? [{ engine: createTavilyEngine({ apiKey: tavily }), dailyMax: DAILY.tavily }] : []),
  ];
  if (engines.length === 0) {
    logError("XVOIS_WEB_SEARCH is on, but no search key is set. The web search is off.");
    return undefined;
  }
  return createWebSearch({ engines, store });
}
