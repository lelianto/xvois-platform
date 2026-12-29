import { MemoryStore } from "@xvois/store";
import { describe, expect, it } from "vitest";
import { createResults, RESULTS } from "../src/results.js";
import { SITES, siteKey } from "../src/site-record.js";
import { agent, DAY, everything, HOUR, person, SHOP, START, world } from "./world.js";

const ID = siteKey("ana", SHOP);
const nothing = { questions: 0, unanswered: 0, quotes: 0, linksGiven: 0, clicks: 0 };

describe("the numbers of an agent", () => {
  it("keeps pages and other agents apart, and adds up 30 days", async () => {
    const w = world();
    await w.goLive();
    await w.sites.results.add(ID, "page", ["questions", "unanswered"]);
    await w.sites.results.add(ID, "agent", ["questions"]);
    w.clock.now += 29 * DAY;
    await w.sites.results.add(ID, "page", ["questions"]);
    const now = () => w.service.results(person(), SHOP);
    expect(await now()).toEqual({
      days: 30,
      since: "2026-12-24T00:00:00.000Z",
      page: { ...nothing, questions: 2, unanswered: 1 },
      agent: { ...nothing, questions: 1 },
    });
    w.clock.now += DAY;
    expect(await now()).toMatchObject({ page: { questions: 1, unanswered: 0 }, agent: { questions: 0 } });
  });

  it("counts every one of many at the same time", async () => {
    const w = world();
    await w.goLive();
    await Promise.all(Array.from({ length: 15 }, () => w.sites.results.add(ID, "agent", ["questions"])));
    expect((await w.service.results(person(), SHOP)).agent.questions).toBe(15);
  });

  it("stores numbers and nothing else", async () => {
    const w = world();
    await w.goLive();
    await w.sites.results.add(ID, "page", ["questions"]);
    expect((await w.store.list(RESULTS)).map(({ data }) => data)).toEqual([{ page: { questions: 1 } }]);
  });

  it("are only for the person who owns the site", async () => {
    const w = world();
    await w.goLive();
    await expect(w.service.results(person("bob"), SHOP)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(w.service.results(agent(), SHOP)).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("stay with the old owner when the domain moves", async () => {
    const w = world();
    await w.goLive();
    await w.sites.results.add(ID, "page", ["questions"]);
    await w.goLive("bob");
    expect((await w.service.results(person("bob"), SHOP)).page).toEqual(nothing);
  });

  it("go away with the site, and a late one does not come back", async () => {
    const w = world();
    await w.goLive();
    await w.sites.results.add(ID, "page", ["questions"]);
    w.clock.now += 40 * DAY;
    await w.sites.results.add(ID, "page", ["questions"]);
    await w.service.remove(person("ana", w.clock.now), SHOP);
    await w.sites.results.add(ID, "page", ["questions"]);
    expect(await w.store.list(RESULTS)).toEqual([]);
  });

  it("are removed by the daily job after 90 days, and not earlier", async () => {
    const w = world();
    await w.goLive();
    await w.sites.results.add(ID, "page", ["questions"]);
    w.clock.now = START + 89 * DAY;
    await w.sites.daily();
    expect(await w.store.list(RESULTS)).toHaveLength(1);
    w.clock.now = START + 91 * DAY;
    await w.sites.daily();
    expect(await w.store.list(RESULTS)).toEqual([]);
  });
});

describe("a store with a problem", () => {
  const site = async () => {
    const store = new MemoryStore();
    await store.transaction(async (tx) => tx.set(SITES, ID, { domain: SHOP }));
    return store;
  };

  it("never stops an answer when it fails", async () => {
    const store = await site();
    store.transaction = async () => Promise.reject(new Error("store is down"));
    const errors: unknown[] = [];
    const results = createResults({ store, now: () => START, onError: (error) => errors.push(error) });
    await expect(results.add(ID, "page", ["questions"])).resolves.toBeUndefined();
    expect(errors).toHaveLength(1);
  });

  it("holds an answer up only for a moment, and gets no endless queue", async () => {
    const store = await site();
    let asked = 0;
    store.transaction = () => {
      asked += 1;
      return new Promise(() => {});
    };
    const results = createResults({ store, now: () => START, waitMs: 5, maxWaiting: 3 });
    await Promise.all(Array.from({ length: 10 }, () => results.add(ID, "page", ["questions"])));
    expect(asked).toBe(3);
  });
});

describe("opening a buy link", () => {
  const link = [{ kind: "link" as const, to: "https://pay.example/lamp" }];
  const clicks = async (w: ReturnType<typeof world>) => (await w.service.results(person(), SHOP)).page.clicks;

  it("counts for a live agent with a link, a few times for each visitor", async () => {
    const w = world();
    await w.goLive("ana", link);
    for (let index = 0; index < 12; index += 1) await w.sites.click({ domain: SHOP, client: "1.1.1.1" });
    expect(await clicks(w)).toBe(10);
    await w.sites.click({ domain: SHOP, client: "2.2.2.2" });
    expect(await clicks(w)).toBe(11);
    w.clock.now += HOUR;
    await w.sites.click({ domain: SHOP, client: "1.1.1.1" });
    expect(await clicks(w)).toBe(12);
  });

  it("does not count without a link, without an agent, or while it is paused", async () => {
    const w = world();
    await w.sites.click({ domain: SHOP, client: "1.1.1.1" });
    const site = await w.goLive();
    await w.sites.click({ domain: SHOP, client: "1.1.1.1" });
    await w.service.approve(person(), SHOP, everything(site, link));
    await w.service.pause(person(), SHOP);
    await w.sites.click({ domain: SHOP, client: "1.1.1.1" });
    expect(await clicks(w)).toBe(0);
  });
});
