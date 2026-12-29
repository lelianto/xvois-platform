import { XvoisError } from "@xvois/shared";
import { MemoryStore } from "@xvois/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createParallelEngine,
  createTavilyEngine,
  createWebSearch,
  type WebSearchEngine,
  webSearchFromEnv,
} from "../../lib/server/web-search.js";

const NOW = Date.parse("2026-12-28T08:00:00.000Z");
const DAY = 86_400_000;

function answers(status: number, body: unknown) {
  const calls: Array<{ url: string; init: RequestInit; body: Record<string, unknown> }> = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(url), init, body: JSON.parse(String(init.body)) });
    return Response.json(body, { status });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const engine = (name: string, reply: () => Promise<Array<{ url: string; title: string; excerpt: string }>>) =>
  ({ name, search: vi.fn(reply) }) satisfies WebSearchEngine;
const page = (url: string) => ({ url, title: "A shop", excerpt: "" });
const refusal = (status: number) => new XvoisError("FETCH_FAILED", "refused", { status });

afterEach(() => vi.restoreAllMocks());

describe("the request to Parallel", () => {
  it("asks for the need in the chosen mode and keeps the key in a header", async () => {
    const { fetchImpl, calls } = answers(200, {
      search_id: "s",
      session_id: "s",
      results: [{ url: "https://shop.example/a", title: null, publish_date: null, excerpts: ["Email  packages\nfrom Rp100.000"] }],
    });
    const found = await createParallelEngine({ apiKey: "secret", mode: "basic", fetchImpl }).search("email 50 ribu per bulan");
    expect(found).toEqual([{ url: "https://shop.example/a", title: "", excerpt: "Email packages from Rp100.000" }]);
    expect(calls[0]?.url).toBe("https://api.parallel.ai/v1/search");
    expect(calls[0]?.init).toMatchObject({ method: "POST", redirect: "error", headers: { "x-api-key": "secret" } });
    expect(calls[0]?.body).toMatchObject({
      search_queries: ["email 50 ribu per bulan"],
      mode: "basic",
      advanced_settings: { max_results: 10, source_policy: { exclude_domains: expect.arrayContaining(["youtube.com"]) } },
    });
    expect(JSON.stringify(calls[0]?.body)).not.toContain("secret");
  });

  it("says only the status when it is refused, because an answer can repeat what a person typed", async () => {
    const { fetchImpl } = answers(402, { error: { message: "private words" } });
    const error = await createParallelEngine({ apiKey: "k", mode: "fast", fetchImpl })
      .search("private words")
      .catch((reason: unknown) => reason);
    expect(error).toMatchObject({ code: "FETCH_FAILED", details: { status: 402 } });
    expect(String(error)).not.toContain("private words");
  });

  it("refuses an answer in another shape", async () => {
    const { fetchImpl } = answers(200, { results: "none" });
    await expect(createParallelEngine({ apiKey: "k", mode: "fast", fetchImpl }).search("x")).rejects.toMatchObject({
      code: "FETCH_FAILED",
    });
  });
});

it("asks Tavily for a basic search, which costs one credit", async () => {
  const { fetchImpl, calls } = answers(200, { results: [{ url: "https://shop.example/", title: "Shop", content: "Prices", score: 0.8 }] });
  expect(await createTavilyEngine({ apiKey: "secret", fetchImpl }).search("hosting murah")).toEqual([
    { url: "https://shop.example/", title: "Shop", excerpt: "Prices" },
  ]);
  expect(calls[0]?.url).toBe("https://api.tavily.com/search");
  expect(calls[0]?.init.headers).toMatchObject({ authorization: "Bearer secret" });
  expect(calls[0]?.body).toMatchObject({
    query: "hosting murah",
    search_depth: "basic",
    max_results: 20,
    exclude_domains: expect.arrayContaining(["youtube.com"]),
  });
});

describe("a web search", () => {
  const search = (
    engines: Array<{ engine: WebSearchEngine; dailyMax: number }>,
    { store = new MemoryStore(), now = () => NOW }: { store?: MemoryStore; now?: () => number } = {},
  ) => createWebSearch({ engines, store, now, onError: () => undefined });

  it("shows each website once and leaves out addresses that are not public web pages", async () => {
    const main = engine("main", async () =>
      [
        "https://www.shop.example/a",
        "https://shop.example/b",
        "http://plain.example/",
        "javascript:alert(1)",
        "https://user:pw@trick.example/",
        "https://127.0.0.1/",
        "https://localhost/",
        "https://other.example/",
      ].map(page),
    );
    const { pages } = await search([{ engine: main, dailyMax: 9 }])("shoes");
    expect(pages.map(({ host }) => host)).toEqual(["shop.example", "plain.example", "other.example"]);
    expect(pages[0]?.url).toBe("https://www.shop.example/a");
  });

  it("puts sellers before articles about sellers, and shows the page of a seller that sells", async () => {
    const main = engine("main", async () => [
      { url: "https://list.example/hosting", title: "10 Hosting Terbaik di Indonesia", excerpt: "" },
      { url: "https://seller.example/blog/why-us", title: "Why us", excerpt: "" },
      { url: "https://other.example/tools", title: "“Alternatif Acme Terbaik di 2026: 12 Platform”", excerpt: "" },
      { url: "https://news.example/berita-terbaru/hosting", title: "Hosting", excerpt: "" },
      { url: "https://seller.example/pricing", title: "Prices", excerpt: "" },
      { url: "https://best.example/", title: "Hosting Murah Terbaik", excerpt: "" },
    ]);
    const { pages } = await search([{ engine: main, dailyMax: 9 }])("hosting");
    expect(pages.map(({ url }) => url)).toEqual([
      "https://seller.example/pricing",
      "https://best.example/",
      "https://list.example/hosting",
      "https://other.example/tools",
      "https://news.example/berita-terbaru/hosting",
    ]);
  });

  it("does not spend a search on an empty text, and shortens a long one", async () => {
    const main = engine("main", async () => []);
    const find = search([{ engine: main, dailyMax: 9 }]);
    expect(await find("  \n ")).toEqual({ pages: [] });
    expect(main.search).not.toHaveBeenCalled();
    await find(`a  b ${"c".repeat(500)}`);
    expect(main.search.mock.calls[0]).toHaveLength(1);
    const [sent] = main.search.mock.calls[0] as unknown as [string];
    expect(sent.startsWith("a b c")).toBe(true);
    expect(sent).toHaveLength(200);
  });

  it("goes to the next engine at the daily limit, for all servers together, and starts again the next day", async () => {
    const main = engine("main", async () => [page("https://main.example/")]);
    const backup = engine("backup", async () => [page("https://backup.example/")]);
    const store = new MemoryStore();
    let at = NOW;
    const make = () =>
      search(
        [
          { engine: main, dailyMax: 1 },
          { engine: backup, dailyMax: 1 },
        ],
        { store, now: () => at },
      );
    expect((await make()("a")).engine).toBe("main");
    expect((await make()("a")).engine).toBe("backup");
    await expect(make()("a")).rejects.toMatchObject({ code: "RATE_LIMITED" });
    at += DAY;
    expect((await make()("a")).engine).toBe("main");
  });

  it("never passes the limit when many people search at once", async () => {
    const main = engine("main", async () => []);
    const find = search([{ engine: main, dailyMax: 3 }]);
    const done = await Promise.allSettled(Array.from({ length: 10 }, () => find("a")));
    expect(done.filter(({ status }) => status === "fulfilled")).toHaveLength(3);
    expect(main.search).toHaveBeenCalledTimes(3);
  });

  it("uses the next engine after a failure, and tries the first one again for the next search", async () => {
    const main = engine("main", async () => Promise.reject(refusal(503)));
    const backup = engine("backup", async () => [page("https://backup.example/")]);
    const find = search([
      { engine: main, dailyMax: 9 },
      { engine: backup, dailyMax: 9 },
    ]);
    expect((await find("a")).engine).toBe("backup");
    await find("a");
    expect(main.search).toHaveBeenCalledTimes(2);
  });

  it.each([401, 402, 429, 432, 433])("leaves an engine alone for a while after status %i", async (status) => {
    const main = engine("main", async () => Promise.reject(refusal(status)));
    const backup = engine("backup", async () => []);
    let at = NOW;
    const find = search(
      [
        { engine: main, dailyMax: 9 },
        { engine: backup, dailyMax: 9 },
      ],
      { now: () => at },
    );
    await find("a");
    await find("a");
    expect(main.search).toHaveBeenCalledTimes(1);
    at += 11 * 60_000;
    await find("a");
    expect(main.search).toHaveBeenCalledTimes(2);
  });

  it("says that the search failed when no engine answers", async () => {
    const main = engine("main", async () => Promise.reject(refusal(500)));
    await expect(search([{ engine: main, dailyMax: 9 }])("a")).rejects.toMatchObject({ code: "FETCH_FAILED" });
  });

  it("stores only a number, never the words or the results", async () => {
    const store = new MemoryStore();
    const main = engine("main", async () => [page("https://main.example/")]);
    await search([{ engine: main, dailyMax: 9 }], { store })("secret need");
    expect(await store.get("web_search_use", "2026-12-28-main")).toEqual({ count: 1 });
  });
});

describe("the settings", () => {
  const env = (values: Record<string, string>) => values as unknown as NodeJS.ProcessEnv;

  it("is off without the switch or without a key", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(webSearchFromEnv(env({ PARALLEL_API_KEY: "k" }), new MemoryStore())).toBeUndefined();
    expect(webSearchFromEnv(env({ XVOIS_WEB_SEARCH: "true" }), new MemoryStore())).toBeUndefined();
  });

  it("is off with an unknown mode, so a typing error never picks the expensive one", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const values = { XVOIS_WEB_SEARCH: "true", PARALLEL_API_KEY: "k", XVOIS_WEB_SEARCH_MODE: "fats" };
    expect(webSearchFromEnv(env(values), new MemoryStore())).toBeUndefined();
  });

  it("works with Parallel, and with Tavily alone", () => {
    expect(webSearchFromEnv(env({ XVOIS_WEB_SEARCH: "true", PARALLEL_API_KEY: "k" }), new MemoryStore())).toBeTypeOf("function");
    expect(webSearchFromEnv(env({ XVOIS_WEB_SEARCH: "true", TAVILY_API_KEY: "k" }), new MemoryStore())).toBeTypeOf("function");
  });
});
