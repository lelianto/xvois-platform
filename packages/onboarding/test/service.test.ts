import { XvoisError } from "@xvois/shared";
import { MemoryStore } from "@xvois/store";
import { describe, expect, it } from "vitest";
import type { OwnerStatement, SiteService } from "../src/contract.js";
import { agent, DAY, everything, HOUR, page, person, product, SHOP, SHOP_PAGES, START, world } from "./world.js";

const HOME = `https://${SHOP}/`;
const RETURNS = `${HOME}returns`;
const refusal = (code: string) => expect.objectContaining({ code });

describe("previews", () => {
  it("shows what a website says, and answers about it, without an account", async () => {
    const { service } = world();
    const preview = await service.preview({ url: " shop.example ", client: "1.1.1.1" });
    expect(preview).toMatchObject({ domain: SHOP, host: SHOP, name: "Harbor Shop" });
    expect(preview.pages.map(({ title }) => title)).toEqual(["Harbor Shop | Lamps by the sea", "Returns"]);
    expect(preview.offers).toMatchObject([{ title: "Sea lamp", price: "USD 80.00", tax: "unknown", sourceUrl: HOME, approvable: true }]);
    expect(preview.offers[0]?.quote).toContain("80.00");
    expect(Date.parse(preview.expiresAt)).toBe(START + DAY);
    expect(await service.getPreview(preview.id)).toEqual(preview);
    const answer = await service.askPreview(preview.id, "Can I return a lamp?");
    expect(answer).toMatchObject({
      answered: true,
      sources: expect.arrayContaining([RETURNS]),
      text: expect.stringContaining("thirty days"),
    });
  });

  it("says when a website shows a price only for who pays a year", async () => {
    const { service, web } = world();
    const yearly = `,"priceSpecification":{"@type":"UnitPriceSpecification","price":"10","priceCurrency":"USD","unitText":"per user per month, billed yearly"}`;
    web.set(HOME, page("Harbor Shop", `${product("Team plan", "10", yearly)}<h1>Harbor Shop</h1><p>For teams.</p>`));
    const { offers } = await service.preview({ url: SHOP, client: "1.1.1.1" });
    expect(offers).toMatchObject([{ title: "Team plan", approvable: false, yearOnly: true }]);
  });

  it("reads one address once for everybody, also when they ask at the same moment", async () => {
    const { service, requests } = world();
    const both = await Promise.all(["1.1.1.1", "2.2.2.2"].map((client) => service.preview({ url: SHOP, client })));
    const later = await service.preview({ url: `${HOME}returns?user=ana`, client: "3.3.3.3" });
    expect(new Set([...both, later].map(({ id }) => id)).size).toBe(1);
    expect(requests.filter((url) => url === HOME)).toHaveLength(1);
    expect(requests.join()).not.toContain("user=ana");
  });

  it("shows the owner the addresses to buy that are on the website, and approves none of them", async () => {
    const w = world();
    w.web.set(`https://${SHOP}/`, page("Harbor Shop", '<h1>Harbor Shop</h1><p>Lamps.</p><a href="/checkout">Buy now</a>'));
    const { id } = await w.service.preview({ url: SHOP, client: "1.1.1.1" });
    const details = await w.service.create(person("ana"), id);
    expect(details.foundLinks).toEqual([{ to: `https://${SHOP}/checkout`, label: "Buy now", sourceUrl: `https://${SHOP}/` }]);
    expect(details.statements).toEqual([]);
  });

  it("reads again after a while, and lets a failed reading be tried again", async () => {
    const { service, clock, down } = world();
    down.sites.add(SHOP);
    await expect(service.preview({ url: SHOP, client: "1.1.1.1" })).rejects.toEqual(refusal("FETCH_FAILED"));
    down.sites.clear();
    const first = await service.preview({ url: SHOP, client: "1.1.1.1" });
    clock.now += 20 * 60_000;
    expect((await service.preview({ url: SHOP, client: "1.1.1.1" })).id).not.toBe(first.id);
  });

  it("limits how many websites one client reads", async () => {
    const { service, web } = world();
    for (let index = 0; index <= 10; index += 1) web.set(`https://s${index}.example/`, page("S", "<p>Hello there.</p>"));
    for (let index = 0; index < 10; index += 1) await service.preview({ url: `s${index}.example`, client: "1.1.1.1" });
    await expect(service.preview({ url: "s10.example", client: "1.1.1.1" })).rejects.toEqual(refusal("RATE_LIMITED"));
    await expect(service.preview({ url: "s10.example", client: "2.2.2.2" })).resolves.toBeDefined();
  });

  it("reads only a few websites at the same time, and frees the place after a failure", async () => {
    let running = 0;
    let most = 0;
    const { service, web, hooks, down } = world({ places: 2 });
    const names = ["a", "b", "c", "d", "e"].map((name) => `${name}.example`);
    for (const name of names) web.set(`https://${name}/`, page("S", "<p>Hello there.</p>"));
    down.sites.add("a.example");
    hooks.onRequest = async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 2));
      running -= 1;
    };
    const results = await Promise.allSettled(names.map((url) => service.preview({ url, client: "1.1.1.1" })));
    expect(results.map(({ status }) => status)).toEqual(["rejected", "fulfilled", "fulfilled", "fulfilled", "fulfilled"]);
    expect(most).toBeLessThanOrEqual(2);
  });

  it("does not tell a wrong preview from an old one", async () => {
    const { service, clock } = world();
    const { id } = await service.preview({ url: SHOP, client: "1.1.1.1" });
    expect(id).toMatch(/^\d{13}-[0-9a-f]{48}$/);
    for (const wrong of ["", "../x", `${id.slice(0, -1)}${id.endsWith("0") ? 1 : 0}`]) {
      await expect(service.getPreview(wrong)).rejects.toEqual(refusal("NOT_FOUND"));
    }
    clock.now += DAY;
    await expect(service.getPreview(id)).rejects.toEqual(refusal("NOT_FOUND"));
    await expect(service.askPreview(id, "Hi?")).rejects.toEqual(refusal("NOT_FOUND"));
    await expect(service.create(person(), id)).rejects.toEqual(refusal("NOT_FOUND"));
  });
});

describe("the way of an owner", () => {
  it("keeps an approved price live but withdraws comparison when the package contents change", async () => {
    const w = world();
    const mail = (description: string) =>
      page("Email sending", product("Starter", "80.00").replace('"description":"Starter"', `"description":"${description}"`));
    w.web.set(HOME, mail("1,000 email sends"));
    await w.setUp();
    const proof = await w.prove();
    const input = everything(proof);
    const [offer] = input.offers;
    if (!offer) throw new Error("Fixture must contain an offer");
    const comparison = { emailsPerPack: 1000, maxPacks: 1 };
    await w.service.approve(person(), SHOP, { ...input, offers: [{ ...offer, comparison }] });
    await w.service.publish(person(), SHOP);
    const approved = async () => (await w.sites.live.find(SHOP))?.approved();
    expect((await approved())?.comparison).toEqual({ [offer.id]: comparison });
    w.clock.now += DAY;
    w.web.set(HOME, mail("500 email sends"));
    await w.service.refresh(person(), SHOP);
    expect((await approved())?.comparison).toBeUndefined();
    expect((await approved())?.offers.map(({ id }) => id)).toContain(offer.id);
    w.clock.now += DAY;
    w.web.set(HOME, mail("1,000 email sends"));
    await w.service.refresh(person(), SHOP);
    expect((await approved())?.comparison).toBeUndefined();
  });

  it("goes from a preview to a live agent, and nothing answers before that", async () => {
    const w = world();
    const site = await w.setUp();
    expect(site).toMatchObject({ domain: SHOP, state: "unverified", statements: [], claim: { dns: { type: "TXT" } } });
    expect(site.pages.every(({ approved }) => !approved)).toBe(true);
    await expect(w.service.approve(person(), SHOP, everything(site))).rejects.toMatchObject({ details: { problem: "NOT_VERIFIED" } });
    await expect(w.service.publish(person(), SHOP)).rejects.toMatchObject({ code: "DOMAIN_VERIFICATION_FAILED" });

    const proven = await w.prove();
    expect(proven).toMatchObject({ state: "draft", ownership: { status: "verified", method: "dns-txt" } });
    await expect(w.service.publish(person(), SHOP)).rejects.toEqual(refusal("CONFLICT"));

    const approved = await w.service.approve(person(), SHOP, everything(proven));
    expect(approved.state).toBe("draft");
    expect(approved.approvedUntil).toBe(new Date(START + 365 * DAY).toISOString());
    expect([...approved.pages, ...approved.offers].every((item) => item.approved)).toBe(true);
    expect(await w.service.ask(person(), SHOP, "How much is the sea lamp?")).toMatchObject({ answered: true, sources: [HOME] });
    expect(await w.visit("How much is the sea lamp?")).toBeUndefined();

    expect((await w.service.publish(person(), SHOP)).state).toBe("live");
    expect((await w.visit("How much is the sea lamp?"))?.text).toContain("80.00");
    expect(await w.sites.live.list()).toMatchObject([{ domain: SHOP, mayQuote: true }]);

    expect((await w.service.pause(person(), SHOP)).state).toBe("paused");
    expect(await w.visit("How much is the sea lamp?")).toBeUndefined();
    expect((await w.service.publish(person(), SHOP)).state).toBe("live");
  });

  it("finds the line on the home page by itself, and logs only the success", async () => {
    const w = world();
    const { claim } = await w.setUp();
    const log = async () => (await w.audit.list("ana")).filter(({ action }) => action === "sites.verify").map(({ result }) => result);
    expect(await w.service.look(person(), SHOP, "html-meta")).toEqual({ problem: "TAG_NOT_FOUND" });
    expect(await log()).toEqual([]);
    const home = SHOP_PAGES[HOME] as string;
    w.web.set(HOME, home.replace("<head>", `<head>${claim.tag.line}`));
    await expect(w.service.look(person("budi"), SHOP, "html-meta")).rejects.toEqual(refusal("NOT_FOUND"));
    expect(await w.service.look(person(), SHOP, "html-meta")).toMatchObject({
      site: { state: "draft", ownership: { method: "html-meta" } },
    });
    expect(await log()).toEqual(["ok"]);

    // The whole way works with this proof, up to a price.
    await w.service.approve(person(), SHOP, everything(await w.service.get(person(), SHOP)));
    expect((await w.service.publish(person(), SHOP)).state).toBe("live");
    expect(await w.sites.live.list()).toMatchObject([{ domain: SHOP, mayQuote: true }]);
    w.web.set(HOME, home);
    await w.claims.recheck(SHOP);
    expect(await w.sites.live.list()).toMatchObject([{ domain: SHOP, mayQuote: false }]);
  });

  it("remembers that the owner approved something, also when nothing of it holds any more", async () => {
    const w = world();
    await w.setUp();
    const proven = await w.prove();
    expect(proven).not.toHaveProperty("approvedBefore");
    const input = everything(proven);
    await w.service.approve(person(), SHOP, { ...input, pages: [] });
    w.web.set(HOME, (SHOP_PAGES[HOME] as string).replaceAll("80.00", "95.00"));
    const after = await w.service.refresh(person(), SHOP);
    expect(after).toMatchObject({ approvedBefore: true });
    expect(after).not.toHaveProperty("approvedUntil");
  });

  it("saves an approval while the clock moves on", async () => {
    let time = START;
    const w = world({ now: () => ++time });
    await w.setUp();
    expect(await w.service.approve(person(), SHOP, everything(await w.prove()))).toMatchObject({ domain: SHOP });
  });

  it("answers only from what was approved", async () => {
    const w = world();
    await w.setUp();
    const site = await w.prove();
    const input = everything(site);
    await w.service.approve(person(), SHOP, { ...input, pages: input.pages.filter(({ url }) => url === HOME), offers: [] });
    await w.service.publish(person(), SHOP);
    expect(JSON.stringify(await w.visit("Can I return a lamp within thirty days?"))).not.toContain("thirty");
  });

  it("refuses a fingerprint of something the owner did not see", async () => {
    const w = world();
    await w.setUp();
    const old = everything(await w.prove());
    w.web.set(RETURNS, page("Returns", "<p>No returns at all.</p>"));
    w.clock.now += HOUR;
    await w.service.refresh(person(), SHOP);
    await expect(w.service.approve(person(), SHOP, old)).rejects.toEqual(refusal("CONFLICT"));
    await expect(
      w.service.approve(person(), SHOP, { ...old, pages: [], offers: [{ id: "x", fingerprint: "0".repeat(64) }] }),
    ).rejects.toEqual(refusal("CONFLICT"));
    await expect(w.service.approve(person(), SHOP, { pages: "all" } as never)).rejects.toEqual(refusal("VALIDATION_FAILED"));
    expect((await w.service.get(person(), SHOP)).pages.some(({ approved }) => approved)).toBe(false);
  });

  it("a second click on create gives the same site, and a second account can prepare the same domain", async () => {
    const w = world();
    const preview = await w.service.preview({ url: SHOP, client: "1.1.1.1" });
    const [one, two] = await Promise.all([w.service.create(person(), preview.id), w.service.create(person(), preview.id)]);
    expect(two.claim).toEqual(one.claim);
    expect(await w.service.list(person())).toHaveLength(1);
    const other = await w.service.create(person("bob"), preview.id);
    expect(other.claim.dns.value).not.toBe(one.claim.dns.value);
  });

  it("allows five domains", async () => {
    const w = world();
    for (let index = 0; index < 6; index += 1) w.web.set(`https://s${index}.example/`, page("S", "<p>Hello there.</p>"));
    const make = async (index: number) =>
      w.service.create(person(), (await w.service.preview({ url: `s${index}.example`, client: "1.1.1.1" })).id);
    for (let index = 0; index < 5; index += 1) await make(index);
    await expect(make(5)).rejects.toEqual(refusal("RATE_LIMITED"));
    await w.service.remove(person(), "s0.example");
    await expect(make(5)).resolves.toBeDefined();
  });

  it("removes everything of a site", async () => {
    const w = world();
    await w.goLive();
    await w.service.remove(person(), SHOP);
    expect(await w.visit("How much is the sea lamp?")).toBeUndefined();
    await expect(w.service.get(person(), SHOP)).rejects.toEqual(refusal("NOT_FOUND"));
    expect(await w.claims.owner(SHOP)).toBeUndefined();
    expect(await w.store.list("sites")).toEqual([]);
    expect(await w.store.list("site_queue")).toEqual([]);
  });

  it("removes all sites of an account, which can then make none", async () => {
    const w = world();
    await w.goLive();
    await w.sites.removeAccountSites("ana");
    await w.sites.removeAccountSites("ana");
    expect(await w.sites.live.list()).toEqual([]);
    expect(await w.store.list("sites")).toEqual([]);
    await expect(w.setUp()).rejects.toEqual(refusal("FORBIDDEN"));
    expect(await w.claims.owner(SHOP)).toBeUndefined();
  });
});

describe("rights", () => {
  const calls: Array<[keyof SiteService, (service: SiteService, actor: Parameters<SiteService["get"]>[0]) => Promise<unknown>]> = [
    ["get", (service, actor) => service.get(actor, SHOP)],
    ["verify", (service, actor) => service.verify(actor, SHOP, "dns-txt")],
    ["look", (service, actor) => service.look(actor, SHOP, "dns-txt")],
    ["approve", (service, actor) => service.approve(actor, SHOP, { pages: [], offers: [], statements: [] })],
    ["ask", (service, actor) => service.ask(actor, SHOP, "Hello?")],
    ["publish", (service, actor) => service.publish(actor, SHOP)],
    ["pause", (service, actor) => service.pause(actor, SHOP)],
    ["refresh", (service, actor) => service.refresh(actor, SHOP)],
    ["setAutomaticUpdates", (service, actor) => service.setAutomaticUpdates(actor, SHOP, false)],
    ["remove", (service, actor) => service.remove(actor, SHOP)],
  ];

  it.each(calls)("%s treats the site of someone else like one that does not exist", async (_name, call) => {
    const w = world();
    await w.goLive();
    const failure = (work: Promise<unknown>) => work.then(() => undefined).catch(({ code, message }: XvoisError) => ({ code, message }));
    const foreign = await failure(call(w.service, person("bob")));
    expect(foreign).toMatchObject({ code: "NOT_FOUND" });
    expect(await failure(call(world().service, person("bob")))).toEqual(foreign);
    expect((await w.service.get(person(), SHOP)).state).toBe("live");
  });

  it("lets an agent do only what its owner allowed, and never what needs a person", async () => {
    const w = world();
    const live = await w.goLive();
    await expect(w.service.list(agent())).resolves.toHaveLength(1);
    await expect(w.service.list(agent({ domains: ["other.example"] }))).resolves.toEqual([]);
    await expect(w.service.get(agent({ domains: ["other.example"] }), SHOP)).rejects.toBeInstanceOf(XvoisError);
    await expect(w.service.pause(agent({ scopes: ["sites:read"] }), SHOP)).rejects.toEqual(refusal("FORBIDDEN"));
    await expect(w.service.approve(agent(), SHOP, everything(live))).rejects.toEqual(refusal("FORBIDDEN"));
    await expect(w.service.publish(agent(), SHOP)).rejects.toEqual(refusal("FORBIDDEN"));
    await expect(w.service.remove(agent(), SHOP)).rejects.toEqual(refusal("FORBIDDEN"));
    await expect(w.service.pause(agent(), SHOP)).resolves.toMatchObject({ state: "paused" });
  });

  it("writes changes and refusals of a person into the log, and leaves those of agents to the agent API", async () => {
    const w = world();
    await w.goLive();
    w.clock.now += DAY;
    await expect(w.service.remove(person("ana", START), SHOP)).rejects.toEqual(refusal("STEP_UP_REQUIRED"));
    const lines = async () => (await w.audit.list("ana", { limit: 50 })).map(({ action, result }) => `${action} ${result}`);
    const seen = await lines();
    for (const line of ["sites.create ok", "sites.verify ok", "sites.approve ok", "sites.publish ok", "sites.remove refused"]) {
      expect(seen).toContain(line);
    }
    const targets = (await w.audit.list("ana", { limit: 50 }))
      .filter(({ action }) => action.startsWith("sites."))
      .map(({ target }) => target);
    expect(new Set(targets)).toEqual(new Set([SHOP]));
    await expect(w.service.publish(agent(), SHOP)).rejects.toEqual(refusal("FORBIDDEN"));
    await w.service.pause(agent(), SHOP);
    expect(await lines()).toEqual(seen);
  });

  it("gives a new token after the old one ran out", async () => {
    const w = world();
    const { claim } = await w.setUp();
    w.clock.now += 8 * DAY;
    await expect(w.service.verify(person("ana", w.clock.now), SHOP, "dns-txt")).rejects.toMatchObject({
      code: "DOMAIN_VERIFICATION_FAILED",
      details: { problem: "TOKEN_EXPIRED" },
    });
    const fresh = (await w.service.get(person(), SHOP)).claim;
    expect(fresh.dns.value).not.toBe(claim.dns.value);
    expect(Date.parse(fresh.expiresAt ?? "")).toBeGreaterThan(w.clock.now);
  });
});

describe("what the owner says", () => {
  const price: OwnerStatement = { kind: "price", title: "Repair", amount: 2_500, currency: "USD", period: "once" };

  it("is named as coming from the owner", async () => {
    const w = world();
    await w.goLive("ana", [{ kind: "fact", text: "The workshop is closed on Sunday." }, price]);
    const closed = await w.visit("Is the workshop closed on Sunday?");
    expect(closed?.text).toContain("According to the owner of Harbor Shop:");
    expect(closed?.text).toContain("closed on Sunday");
    expect(closed?.text).not.toContain("xvois-owner");
    expect(closed?.sources).toEqual([]);
    const repair = await w.visit("How much is a repair?");
    expect(repair?.text).toMatch(/According to the owner[\s\S]*25\.00/);
  });

  it("puts tax into the approved price, and asks again when the website changes", async () => {
    const w = world();
    await w.setUp();
    const site = await w.prove();
    const offerId = site.offers[0]?.id ?? "";
    await w.service.approve(person(), SHOP, everything(site, [{ kind: "tax", offerId, included: true }]));
    await w.service.publish(person(), SHOP);
    const live = await w.sites.live.find(SHOP);
    expect(live?.approved().offers[0]?.price.tax.treatment).toBe("included");
    expect((await w.visit("How much is the sea lamp?"))?.text).toContain("according to the owner: tax is included");
    w.web.set(HOME, page("Harbor Shop", `${product("Sea lamp", "90.00")}<h1>Harbor Shop</h1><p>Sea lamp for 90.00 dollars.</p>`));
    w.clock.now += HOUR;
    const changed = await w.service.refresh(person(), SHOP);
    expect(changed.notice).toContain("changed on the website");
    expect((await w.sites.live.find(SHOP))?.approved().offers ?? []).toEqual([]);
  });

  it("does not count against the website", async () => {
    const w = world();
    await w.setUp();
    const site = await w.prove();
    const wrong: OwnerStatement = { ...price, title: "Sea lamp", amount: 100 };
    await expect(w.service.approve(person(), SHOP, everything(site, [wrong]))).rejects.toEqual(refusal("CONFLICT"));
    await expect(w.service.approve(person(), SHOP, everything(site, [price, { ...price, amount: 1 }]))).rejects.toEqual(
      refusal("CONFLICT"),
    );
    await expect(w.service.approve(person(), SHOP, everything(site, [{ ...price, amount: 1.5 }]))).rejects.toEqual(
      refusal("VALIDATION_FAILED"),
    );
  });

  it("a statement alone is enough to go live", async () => {
    const w = world();
    await w.setUp();
    await w.prove();
    await w.service.approve(person(), SHOP, { pages: [], offers: [], statements: [{ kind: "fact", text: "We open at nine." }] });
    expect((await w.service.publish(person(), SHOP)).state).toBe("live");
    expect((await w.visit("When do you open?"))?.text).toContain("nine");
  });
});

describe("content that changes", () => {
  it("is not answered any more, while the rest goes on", async () => {
    const w = world();
    await w.goLive();
    w.web.set(RETURNS, page("Returns", "<p>Customers cannot return anything.</p>"));
    w.clock.now += HOUR;
    const site = await w.service.refresh(person(), SHOP);
    expect(site).toMatchObject({ state: "live", notice: expect.stringContaining("1 approved part") });
    expect(site.pages.find(({ url }) => url === RETURNS)?.approved).toBe(false);
    expect((await w.visit("Can customers return a lamp?"))?.text ?? "").not.toMatch(/thirty|cannot return/);
    expect((await w.visit("How much is the sea lamp?"))?.text).toContain("80.00");
    // The old text comes back, but the owner has to look again.
    w.web.set(RETURNS, page("Returns", "<h1>Returns</h1><p>Customers can return a lamp within thirty days.</p>"));
    w.clock.now += HOUR;
    expect((await w.service.refresh(person(), SHOP)).pages.find(({ url }) => url === RETURNS)?.approved).toBe(false);
  });

  it("holds an approval for a year while the website stays the same", async () => {
    const w = world();
    await w.goLive();
    for (let days = 0; days < 360; days += 5) {
      w.clock.now += 5 * DAY;
      await w.sites.daily();
    }
    expect((await w.visit("How much is the sea lamp?"))?.text).toContain("80.00");
    w.clock.now = START + 365 * DAY + 1;
    await w.sites.daily();
    expect(await w.visit("How much is the sea lamp?")).toBeUndefined();
    expect(await w.service.get(person(), SHOP)).toMatchObject({ state: "draft", notice: expect.stringContaining("ran out") });
  }, 30_000);

  it("stops after a week without a reading", async () => {
    const w = world();
    await w.goLive();
    w.down.sites.add(SHOP);
    w.clock.now += 6 * DAY;
    await expect(w.service.refresh(person(), SHOP)).rejects.toEqual(refusal("FETCH_FAILED"));
    expect((await w.service.get(person(), SHOP)).notice).toContain("could not be read");
    expect(await w.visit("How much is the sea lamp?")).toBeDefined();
    w.clock.now += DAY;
    expect(await w.visit("How much is the sea lamp?")).toBeUndefined();
  });

  it("does not follow a website that moved to another domain", async () => {
    const w = world();
    await w.goLive();
    w.web.set(HOME, { status: 301, location: "https://other.example/" });
    w.web.set("https://other.example/", page("Other", "<p>Another shop.</p>"));
    await expect(w.service.refresh(person(), SHOP)).rejects.toMatchObject({ message: expect.stringContaining("other.example") });
    expect((await w.service.get(person(), SHOP)).host).toBe(SHOP);
  });

  it("limits how often an owner reads the website again", async () => {
    const w = world();
    await w.setUp();
    for (let index = 0; index < 10; index += 1) await w.service.refresh(person(), SHOP);
    await expect(w.service.refresh(person(), SHOP)).rejects.toEqual(refusal("RATE_LIMITED"));
  });
});

describe("things at the same time", () => {
  /** Stops the reading of a website in the middle, so something else can happen. */
  function pausedReading(w: ReturnType<typeof world>) {
    let go = () => {};
    let started = () => {};
    const reading = new Promise<void>((resolve) => {
      started = resolve;
    });
    const wait = new Promise<void>((resolve) => {
      go = resolve;
    });
    w.hooks.onRequest = async (url) => {
      if (url !== RETURNS) return;
      started();
      await wait;
    };
    return { reading, go: () => go() };
  }

  it("keeps an approval that was given while the website was read", async () => {
    const w = world();
    await w.setUp();
    const site = await w.prove();
    w.clock.now += HOUR;
    const { reading, go } = pausedReading(w);
    const refresh = w.service.refresh(person(), SHOP);
    await reading;
    await w.service.approve(person("ana", w.clock.now), SHOP, everything(site));
    go();
    await refresh;
    const after = await w.service.get(person(), SHOP);
    expect([...after.pages, ...after.offers].every(({ approved }) => approved)).toBe(true);
  });

  it("does not let an approval of the old text reach the new one", async () => {
    const w = world();
    await w.setUp();
    const site = await w.prove();
    w.clock.now += HOUR;
    w.web.set(RETURNS, page("Returns", "<p>Nobody may return anything.</p>"));
    const results = await Promise.allSettled([
      w.service.refresh(person(), SHOP),
      w.service.approve(person("ana", w.clock.now), SHOP, everything(site)),
    ]);
    expect(results[0]?.status).toBe("fulfilled");
    const after = await w.service.get(person(), SHOP);
    expect(after.pages.find(({ url }) => url === RETURNS)).toMatchObject({ approved: false });
    expect(after.pages.find(({ url }) => url === RETURNS)?.excerpt).toContain("Nobody");
  });

  it("a pause during the reading stays a pause", async () => {
    const w = world();
    await w.goLive();
    w.clock.now += HOUR;
    const { reading, go } = pausedReading(w);
    const refresh = w.service.refresh(person(), SHOP);
    await reading;
    await w.service.pause(person(), SHOP);
    go();
    await refresh;
    expect((await w.service.get(person(), SHOP)).state).toBe("paused");
  });

  it("a site that was removed during the reading does not come back", async () => {
    const w = world();
    await w.goLive();
    w.clock.now += HOUR;
    const { reading, go } = pausedReading(w);
    const refresh = w.service.refresh(person(), SHOP);
    await reading;
    await w.service.remove(person("ana", w.clock.now), SHOP);
    go();
    await expect(refresh).rejects.toEqual(refusal("NOT_FOUND"));
    expect(await w.store.list("sites")).toEqual([]);
    expect((await w.store.list<{ owner: string }>("site_contents")).filter(({ data }) => data.owner.startsWith("site:"))).toEqual([]);
  });

  it("never waits for the network inside a transaction", async () => {
    const store = new MemoryStore();
    let inside = 0;
    const real = store.transaction.bind(store);
    store.transaction = (work) =>
      real(async (tx) => {
        inside += 1;
        try {
          return await work(tx);
        } finally {
          inside -= 1;
        }
      });
    const w = world({ store });
    w.hooks.onRequest = () => expect(inside).toBe(0);
    await w.goLive();
    w.clock.now += DAY;
    await w.sites.daily();
    expect(w.requests.length).toBeGreaterThan(5);
    expect(w.errors).toEqual([]);
  });
});

describe("the proof of a domain", () => {
  it("stops prices first and the agent after the grace time, and comes back with the proof", async () => {
    const w = world();
    await w.goLive();
    w.dns.clear();
    w.clock.now += DAY;
    await w.sites.daily();
    expect(await w.sites.live.find(SHOP)).toMatchObject({ mayQuote: false });
    expect((await w.service.get(person(), SHOP)).notice).toContain("Quotes have stopped");
    w.clock.now += 4 * DAY;
    await w.sites.daily();
    expect(await w.sites.live.find(SHOP)).toBeUndefined();
    expect((await w.service.get(person(), SHOP)).state).toBe("held");
    await w.prove();
    expect(await w.sites.live.find(SHOP)).toMatchObject({ mayQuote: true });
  });

  it("asks for a new record when another account took the domain and this page was still open", async () => {
    const w = world();
    await w.goLive();
    await w.setUp("bob");
    await w.prove("bob");
    await expect(w.service.verify(person(), SHOP, "dns-txt")).rejects.toMatchObject({ details: { problem: "TOKEN_EXPIRED" } });
    expect((await w.service.get(person(), SHOP)).claim.status).toBe("pending");
  });

  it("belongs to who proved it last, and nothing of the earlier owner stays live", async () => {
    const w = world();
    await w.goLive();
    await w.setUp("bob");
    await w.prove("bob");
    expect(await w.sites.live.find(SHOP)).toBeUndefined();
    expect(await w.service.get(person(), SHOP)).toMatchObject({ state: "unverified", notice: expect.stringContaining("Another account") });
    await expect(w.service.publish(person(), SHOP)).rejects.toMatchObject({ code: "DOMAIN_VERIFICATION_FAILED" });
    // Ana gets the domain back, and starts without the old approvals.
    const back = await w.prove();
    expect(back.state).toBe("draft");
    expect(back.pages.some(({ approved }) => approved)).toBe(false);
    expect(await w.sites.live.find(SHOP)).toBeUndefined();
  });
});
