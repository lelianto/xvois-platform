import type { ExcerptSelector } from "@xvois/runtime";
import { XvoisError } from "@xvois/shared";
import { describe, expect, it, vi } from "vitest";
import { HOUR, SHOP, world } from "../../../../packages/onboarding/test/world.js";
import { siteAddress } from "../../lib/seller-search.js";
import { createApi } from "../../lib/server/api.js";
import { createSearchHttp, createSellerSearch } from "../../lib/server/seller-search.js";
import { type SellerDirectory, withPublishedSites } from "../../lib/server/sellers.js";
import type { FoundWebsite, WebSearch } from "../../lib/server/web-search.js";

const client = "1.1.1.1";
const none: SellerDirectory = { find: async () => undefined, live: async () => [] };
const website = (host: string, article = false): FoundWebsite => ({ host, url: `https://${host}/p`, title: host, excerpt: "", article });

async function setup(options: { live?: boolean; found?: FoundWebsite[]; select?: ExcerptSelector; webSearch?: WebSearch | null } = {}) {
  const w = world();
  if (options.live !== false) await w.goLive();
  const sellers = withPublishedSites(none, { sites: () => w.sites.live });
  const webSearch = vi.fn(options.webSearch ?? (async () => ({ pages: options.found ?? [] })));
  const search = createSellerSearch({
    sellers,
    glances: w.sites.glances,
    store: w.store,
    now: () => w.clock.now,
    ...(options.select ? { select: options.select } : {}),
    ...(options.webSearch === null ? {} : { webSearch }),
  });
  return { ...w, search, webSearch };
}

describe("what a buyer typed", () => {
  it.each([
    ["shop.example", "https://shop.example/"],
    [" https://shop.example/lamps?ref=1#x ", "https://shop.example/lamps"],
  ])("takes %s as an address", (text, address) => expect(siteAddress(text)).toBe(address));

  it.each(["lamp", "sepatu di bawah 500.000", "Rp500.000", "3.5", "javascript:alert(1)", ""])("takes %s as a need", (text) =>
    expect(siteAddress(text)).toBeUndefined(),
  );
});

describe("the address of a website", () => {
  it("leads to its agent, with and without www", async () => {
    const { search, webSearch } = await setup();
    for (const text of [SHOP, `https://www.${SHOP}/returns`]) {
      expect(await search({ text, client })).toMatchObject({
        kind: "address",
        agent: { domain: SHOP, name: "Harbor Shop", offers: [{ title: "Sea lamp", price: expect.stringContaining("80.00") }] },
        websites: [],
      });
    }
    expect(webSearch).not.toHaveBeenCalled();
  });

  it("leads to the website when there is no agent, unless it is left out", async () => {
    const { search, sites } = await setup();
    const text = "www.other.example/pricing";
    expect(await search({ text, client })).toEqual({
      kind: "address",
      host: "www.other.example",
      websites: [{ host: "other.example", url: "https://www.other.example/pricing", title: "" }],
    });
    await sites.glances.hide({ domain: "other.example", hidden: true, reason: "x" });
    expect(await search({ text, client })).toEqual({ kind: "address", host: "www.other.example", websites: [] });
  });
});

describe("a need", () => {
  it("does not search the web when a relevant agent is already available", async () => {
    const { search, webSearch } = await setup({ found: [website("lamps.example"), website(SHOP), website("list.example", true)] });
    expect(await search({ text: "a lamp for my desk", client })).toMatchObject({
      agents: [{ domain: SHOP }],
      websites: [],
      articles: [],
      web: "skipped",
    });
    expect(webSearch).not.toHaveBeenCalled();
  });

  it("filters approved prices by currency, billing unit and a maximum in minor units", async () => {
    const { search, webSearch } = await setup({ found: [website("lamps.example"), website(SHOP), website("list.example", true)] });
    const budget = { amount: 8_000, currency: "USD", billingUnit: "once" } as const;
    const request = { text: "lamp", client };
    expect(await search({ ...request, budget })).toMatchObject({
      agents: [{ domain: SHOP, offers: [{ title: "Sea lamp" }] }],
      websites: [],
      articles: [],
      web: "skipped",
    });
    expect(webSearch).not.toHaveBeenCalled();
    for (const other of [
      { ...budget, amount: 7_999 },
      { ...budget, currency: "IDR" },
      { ...budget, billingUnit: "per_month" },
    ] as const) {
      expect(await search({ ...request, budget: other })).toMatchObject({
        agents: [],
        websites: [{ host: "lamps.example" }],
        articles: [{ host: "list.example" }],
        web: "searched",
      });
      expect(await search({ ...request, text: SHOP, budget: other })).toMatchObject({ kind: "address", agent: { offers: [] } });
    }
    expect(webSearch.mock.calls).toEqual([["lamp"], ["lamp"], ["lamp"]]);
  });

  it("finds no agent by words that everybody uses", async () => {
    const { search } = await setup({ found: [website("cater.example")] });
    expect(await search({ text: "harga paket katering untuk kantor", client })).toMatchObject({
      agents: [],
      websites: [{ host: "cater.example" }],
    });
  });

  it("shows a joined seller that only the web search knows, once and as an agent", async () => {
    const { search, webSearch } = await setup({ found: [website(SHOP), website("b.example"), website("list.example", true)] });
    expect(await search({ text: "penerangan meja", client })).toMatchObject({
      agents: [{ domain: SHOP }],
      websites: [],
      articles: [],
      web: "searched",
    });
    expect(webSearch).toHaveBeenCalledWith("penerangan meja");
  });

  it("leaves out websites whose owner asked for it", async () => {
    const { search, sites } = await setup({ found: [website("a.example"), website("b.example")] });
    await sites.glances.hide({ domain: "a.example", hidden: true, reason: "x" });
    expect(await search({ text: "katering", client })).toMatchObject({ websites: [{ host: "b.example" }] });
  });

  it("lets a model find agents by meaning, and compares words when it fails", async () => {
    const select = vi.fn<ExcerptSelector>(async () => ({ answered: true, picks: [0, 0, 99] }));
    const w = await setup({ select });
    expect(await w.search({ text: "penerangan meja", client })).toMatchObject({ agents: [{ domain: SHOP }], web: "skipped" });
    expect(select.mock.calls[0]?.[0].excerpts[0]).toContain("Sea lamp");
    select.mockResolvedValueOnce({ answered: false, picks: [0] });
    expect(await w.search({ text: "lamp", client })).toMatchObject({ agents: [] });
    select.mockRejectedValueOnce(new Error("down"));
    expect(await w.search({ text: "lamp", client })).toMatchObject({ agents: [{ domain: SHOP }] });
  });

  it("says why there are no other websites", async () => {
    const text = "katering";
    expect(await (await setup({ webSearch: null })).search({ text, client })).toMatchObject({ web: "off" });
    const failing = (code: "FETCH_FAILED" | "RATE_LIMITED") => async () => Promise.reject(new XvoisError(code, "x"));
    expect(await (await setup({ webSearch: failing("FETCH_FAILED") })).search({ text, client })).toMatchObject({ web: "failed" });
    expect(await (await setup({ webSearch: failing("RATE_LIMITED") })).search({ text, client })).toMatchObject({ web: "limited" });
  });

  it("keeps one visitor from using up the searches of all", async () => {
    const { search, webSearch, clock } = await setup();
    for (let index = 0; index < 8; index += 1) await search({ text: "katering", client });
    expect(await search({ text: "katering", client })).toMatchObject({ web: "limited" });
    expect(webSearch).toHaveBeenCalledTimes(8);
    expect(await search({ text: "katering", client: "2.2.2.2" })).toMatchObject({ web: "searched" });
    clock.now += HOUR;
    expect(await search({ text: "katering", client })).toMatchObject({ web: "searched" });
  });
});

it("answers only pages of XVOIS, and refuses other fields", async () => {
  const { search, sites } = await setup();
  const api = createApi({ publicUrl: "https://xvois.com", sessions: { read: async () => undefined } });
  const http = createSearchHttp({ api, search, glances: sites.glances });
  const send = (body: unknown, origin = "https://xvois.com") =>
    new Request("https://xvois.com/api/search", {
      method: "POST",
      headers: { origin, "content-type": "application/json", "x-forwarded-for": client },
      body: JSON.stringify(body),
    });
  expect((await http.search(send({ text: "lamp" }))).status).toBe(200);
  expect((await http.search(send({ text: "lamp" }, "https://other.example"))).status).toBe(403);
  for (const body of [
    {},
    { text: " " },
    { text: "x".repeat(301) },
    { text: "lamp", more: 1 },
    { text: "lamp", budget: { amount: 5.5, currency: "USD", billingUnit: "once" } },
    { text: "lamp", budget: { amount: 8_000, currency: "usd", billingUnit: "once" } },
    { text: "lamp", budget: { amount: 8_000, currency: "USD", billingUnit: "year" } },
  ]) {
    expect((await http.search(send(body))).status).toBe(400);
  }
  expect((await http.search(send({ text: "lamp", budget: { amount: 8_000, currency: "USD", billingUnit: "once" } }))).status).toBe(200);
  expect(await (await http.website(send({ url: SHOP }))).json()).toMatchObject({ host: SHOP, offers: [{ title: "Sea lamp" }] });
  expect((await http.website(send({ url: "http://127.0.0.1/" }))).status).toBe(400);
});
