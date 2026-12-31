import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyQuote } from "@xvois/trust";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DAY, everything, page, person, product, SHOP, world } from "../../../../packages/onboarding/test/world.js";
import { acceptQuote } from "../../lib/quote-check.js";
import { createSellerAgents } from "../../lib/server/agents.js";
import { createCommerce } from "../../lib/server/commerce.js";
import { createCommerceHttp } from "../../lib/server/http.js";
import { createSellerDirectory, deriveSellerKey, type SellerDirectory, withPublishedSites } from "../../lib/server/sellers.js";
import { createTestKey } from "../seller-fixture.js";

const MASTER_KEY = Buffer.alloc(32, 7).toString("base64");
const none: SellerDirectory = { find: async () => undefined, live: async () => [] };

function setup(files = none) {
  const w = world();
  const errors: unknown[] = [];
  const state = { on: true };
  const sellers = withPublishedSites(files, {
    sites: () => (state.on ? w.sites.live : undefined),
    keyFor: (name) => deriveSellerKey(MASTER_KEY, name),
    onError: (error) => errors.push(error),
  });
  const count = w.sites.results.add;
  const commerce = createCommerce({ sellers, count, now: () => w.clock.now });
  const agents = createSellerAgents({ sellers, commerce, count, siteUrl: "https://xvois.com" });
  const http = createCommerceHttp({ commerce, agents, siteUrl: "https://xvois.com", onError: (error) => errors.push(error) });
  return { ...w, sellers, commerce, agents, http, errors, state };
}

describe("an agent from the store", () => {
  it("answers, lists prices and signs quotes that its key file proves", async () => {
    const w = setup();
    await w.goLive();
    expect(await w.agents.list()).toMatchObject([{ domain: SHOP, name: "Harbor Shop" }]);
    expect((await w.agents.card(SHOP))?.skills.map(({ id }) => id)).toContain("request_quote");
    const [offer] = await w.commerce.listOffers({ seller: SHOP });
    const quote = await w.commerce.requestQuote({ seller: SHOP, offerId: offer?.id ?? "" });
    const keys = (await w.agents.keys(SHOP)) as { keys: Array<{ x: string }> };
    const publicKey = keys.keys[0]?.x ?? "";
    expect(verifyQuote(quote, { now: new Date(w.clock.now), publicKey, expected: { domain: SHOP } })).toMatchObject({ valid: true });
    expect(quote).toMatchObject({ totals: { total: { amount: 8_000, currency: "USD" } } });
  });

  it("looks at the website before it signs a price, and signs no old one", async () => {
    const w = setup();
    await w.goLive();
    const commerce = createCommerce({ sellers: w.sellers, confirmPrice: w.sites.confirmPrice, now: () => w.clock.now });
    const [offer] = await commerce.listOffers({ seller: SHOP });
    const ask = () => commerce.requestQuote({ seller: SHOP, offerId: offer?.id ?? "" });
    expect(await ask()).toMatchObject({ totals: { total: { amount: 8_000 } } });
    w.clock.now += 6 * 60_000;
    w.down.sites.add(SHOP);
    await expect(ask()).rejects.toMatchObject({ code: "OFFER_STALE" });
    w.down.sites.clear();
    w.web.set(`https://${SHOP}/`, page("Harbor Shop", `${product("Sea lamp", "95.00")}<p>Sea lamp for 95.00 dollars.</p>`));
    await expect(ask()).rejects.toMatchObject({ code: "OFFER_INVALID" });
    expect(await commerce.listOffers({ seller: SHOP })).toEqual([]);
  });

  it("publishes the hosted key only with active owner delegation and retires it when withdrawn", async () => {
    const w = setup();
    await w.goLive();
    const site = await w.service.get(person(), SHOP);
    const regular = await w.agents.keys(SHOP);
    expect(regular).not.toHaveProperty("verification");
    const delegated = () => w.http.agents.keys(new Request(`https://xvois.com/agents/${SHOP}/jwks.json`), SHOP, true);
    expect((await delegated()).status).toBe(404);
    const approved = everything(site);
    await w.service.approve(person(), SHOP, { ...approved, hostedQuoteKey: true });
    const hosted = await w.agents.keys(SHOP);
    expect(hosted).toMatchObject({ verification: "xvois" });
    expect(hosted?.keys).not.toEqual(regular?.keys);
    const published = await delegated();
    expect(published.headers.get("content-type")).toBe("application/jwk-set+json");
    expect(await published.json()).toEqual({ keys: hosted?.keys });
    const quote = await w.commerce.requestQuote({ seller: SHOP, offerId: site.offers[0]?.id ?? "" });
    const acceptance = await acceptQuote(quote, null);
    await w.service.approve(person(), SHOP, approved);
    expect(await w.agents.keys(SHOP)).toEqual(hosted);
    const pages = { part: "pages" as const, pages: approved.pages, offers: [], statements: [] };
    await w.service.approve(person(), SHOP, pages);
    expect(await w.agents.keys(SHOP)).toEqual(hosted);
    await expect(w.service.approve(person(), SHOP, { ...pages, hostedQuoteKey: false })).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
    });
    await w.service.approve(person(), SHOP, { ...approved, hostedQuoteKey: false });
    expect(await w.agents.keys(SHOP)).toEqual(regular);
    expect((await delegated()).status).toBe(404);
    await expect(w.commerce.agree({ quote, ...acceptance })).rejects.toMatchObject({ code: "QUOTE_SIGNATURE_INVALID" });
    await w.service.approve(person(), SHOP, { ...approved, hostedQuoteKey: true });
    expect((await w.agents.keys(SHOP))?.keys).not.toEqual(hosted?.keys);
    await expect(w.commerce.agree({ quote, ...acceptance })).rejects.toMatchObject({ code: "QUOTE_SIGNATURE_INVALID" });
  });

  it("signs the price and the tax that the owner stated", async () => {
    const w = setup();
    await w.setUp();
    const site = await w.prove();
    const input = everything(site, [
      { kind: "tax", offerId: site.offers[0]?.id ?? "", included: true },
      { kind: "price", title: "Repair", amount: 2_500, currency: "USD", period: "once" },
    ]);
    await w.service.approve(person(), SHOP, input);
    await w.service.publish(person(), SHOP);
    const offers = await w.commerce.listOffers({});
    expect(offers).toHaveLength(2);
    for (const { id, title } of offers) {
      const quote = await w.commerce.requestQuote({ seller: SHOP, offerId: id });
      expect(quote.merchant.verified, title).toBe(true);
    }
  });

  it("tells other agents where to buy, next to the prices and the quote and not in them", async () => {
    const w = setup();
    await w.goLive();
    const run = async (id: string, input: object) => {
      const action = (await w.agents.actions(SHOP))?.actions.find((item) => item.id === id);
      return (await action?.run(input as never, {} as never)) as { data: Record<string, unknown> };
    };
    const before = await run("list_offers", {});
    expect(before.data).not.toHaveProperty("buyUrls");
    const question = { question: "How much is the sea lamp?" };
    expect((await run("ask", question)).data).not.toHaveProperty("buyUrl");
    const site = await w.service.get(person(), SHOP);
    const offerId = site.offers[0]?.id ?? "";
    await w.service.approve(person(), SHOP, everything(site, [{ kind: "link", to: "https://pay.example/lamp" }]));
    const after = await run("list_offers", {});
    expect(after.data.buyUrls).toEqual({ [offerId]: "https://pay.example/lamp" });
    expect((await run("ask", question)).data).toMatchObject({
      answered: true,
      offerIds: [offerId],
      buyUrl: "https://pay.example/lamp",
    });
    expect((await run("ask", { question: "Do you sell helicopters?", offerId })).data).not.toHaveProperty("buyUrl");
    const answer = await run("request_quote", { offerId });
    expect(answer.data.buyUrl).toBe("https://pay.example/lamp");
    expect(JSON.stringify([after.data.offers, answer.data.quote])).not.toContain("pay.example");
  });

  it("counts 20 test questions, quotes and links for its owner, by who asked", async () => {
    const w = setup();
    await w.goLive("ana", [{ kind: "link", to: "https://pay.example/lamp" }]);
    const offerId = (await w.service.get(person(), SHOP)).offers[0]?.id ?? "";
    const post = (url: string, body: object, origin?: string) =>
      new Request(`https://xvois.com${url}`, {
        method: "POST",
        headers: { "content-type": "application/json", "A2A-Version": "1.0", ...(origin ? { origin } : {}) },
        body: JSON.stringify(body),
      });
    const send = async (part: object, origin?: string) => {
      const message = { messageId: "m", role: "ROLE_USER", parts: [part] };
      const body = { jsonrpc: "2.0", id: 1, method: "SendMessage", params: { message } };
      const response = await w.http.agents.a2a(post(`/agents/${SHOP}/a2a`, body, origin), SHOP);
      expect(await response.json()).toHaveProperty("result");
    };
    const page = "https://xvois.com";
    for (let index = 0; index < 8; index += 1) await send({ text: "How much is the sea lamp?" }, page);
    for (let index = 0; index < 5; index += 1) await send({ text: "Do you sell helicopters?" }, page);
    for (let index = 0; index < 4; index += 1) await send({ text: "How much is the sea lamp?" });
    for (let index = 0; index < 3; index += 1) await send({ text: "Do you sell helicopters?" }, "https://other.example");
    await send({ data: { action: "list_offers" } });
    await send({ data: { action: "request_quote", offerId } });
    expect((await w.http.quote(post("/api/quotes", { seller: SHOP, offerId }, page))).status).toBe(200);
    expect((await w.http.quote(post("/api/quotes", { seller: SHOP, offerId: "none" }, page))).status).toBe(404);
    // The owner who tries the agent is not a visitor.
    await w.service.ask(person(), SHOP, "How much is the sea lamp?");
    expect(await w.service.results(person(), SHOP)).toMatchObject({
      page: { questions: 13, unanswered: 5, quotes: 1, linksGiven: 8, clicks: 0 },
      agent: { questions: 7, unanswered: 3, quotes: 1, linksGiven: 6, clicks: 0 },
    });
    expect(w.errors).toEqual([]);
  });

  it("is gone with a pause, and promises no price while the proof is missing", async () => {
    const w = setup();
    await w.goLive();
    const [offer] = await w.commerce.listOffers({});
    const order = { seller: SHOP, offerId: offer?.id ?? "" };
    const quote = await w.commerce.requestQuote(order);
    w.dns.clear();
    w.clock.now += DAY;
    await w.sites.daily();
    await expect(w.commerce.requestQuote(order)).rejects.toMatchObject({ code: "OFFER_INVALID" });
    await expect(w.commerce.agree({ quote, buyerKey: "k", acceptance: "a" })).rejects.toMatchObject({ code: "OFFER_INVALID" });
    expect((await w.agents.card(SHOP))?.skills.map(({ id }) => id)).not.toContain("request_quote");
    await w.service.pause(person(), SHOP);
    expect(await w.agents.card(SHOP)).toBeUndefined();
    expect(await w.agents.keys(SHOP)).toBeUndefined();
    await expect(w.commerce.requestQuote(order)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("gets a new key when the domain moves to another account", async () => {
    const w = setup();
    await w.goLive();
    const before = await w.agents.keys(SHOP);
    expect(before).toMatchObject({ keys: [{ kid: deriveSellerKey(MASTER_KEY, SHOP).keyId }] });
    await w.goLive("bob");
    expect(await w.agents.keys(SHOP)).not.toEqual(before);
  });

  it("does not replace a seller from files, and files work without the store", async () => {
    const file = { domain: SHOP, name: "From a file", approved: () => ({ offers: [], pages: [] }) };
    const w = setup({ find: async (domain) => (domain === SHOP ? (file as never) : undefined), live: async () => [file as never] });
    await w.goLive();
    expect((await w.sellers.find(SHOP))?.name).toBe("From a file");
    expect(await w.sellers.live()).toEqual([file]);
    w.sites.live.list = async () => Promise.reject(new Error("store is down"));
    expect(await w.sellers.live()).toEqual([file]);
    expect(w.errors).toHaveLength(1);
    w.state.on = false;
    expect(await w.sellers.live()).toEqual([file]);
    expect(await w.sellers.find("other.example")).toBeUndefined();
  });

  it("says that it is our problem when the store fails", async () => {
    const w = setup();
    w.sites.live.find = async () => Promise.reject(new Error("store is down"));
    await expect(w.agents.card(SHOP)).rejects.toMatchObject({ code: "CONFIG_ERROR" });
  });

  it("keeps the exact host in quotes for a site with www", async () => {
    const w = setup();
    w.web.set(`https://${SHOP}/`, { status: 301, location: `https://www.${SHOP}/` });
    w.web.set(`https://www.${SHOP}/`, page("Harbor Shop", `${product("Sea lamp", "80.00")}<h1>Harbor Shop</h1><p>Sea lamp for 80.00.</p>`));
    await w.goLive();
    for (const name of [SHOP, `www.${SHOP}`]) expect((await w.sellers.find(name))?.domain).toBe(`www.${SHOP}`);
    const [offer] = await w.commerce.listOffers({ seller: SHOP });
    expect((await w.commerce.requestQuote({ seller: SHOP, offerId: offer?.id ?? "" })).merchant.domain).toBe(`www.${SHOP}`);
  });
});

describe("the whole server with a website on this computer", () => {
  let folder: string;
  let server: Server;
  let siteUrl: string;

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "xvois-site-"));
    server = createServer((request, response) => {
      const found = request.url === "/";
      response.writeHead(found ? 200 : 404, { "content-type": "text/html" });
      response.end(found ? page("Harbor Shop", "<h1>Harbor Shop</h1><p>We repair lamps on Monday.</p>") : "");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    siteUrl = `http://shop.localhost:${(server.address() as AddressInfo).port}/`;
    vi.resetModules();
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await new Promise((resolve) => server.close(resolve));
    await rm(folder, { recursive: true, force: true });
  });

  const start = async (env: Record<string, string>) => {
    for (const [name, value] of Object.entries({ XVOIS_STORE: "memory", XVOIS_SELLERS_DIR: folder, K_SERVICE: "", ...env })) {
      vi.stubEnv(name, value);
    }
    return { ...(await import("../../lib/server/platform.js")), ...(await import("../../lib/server/sellers.js")) };
  };

  it("sets up a local site with DNS from a file", async () => {
    const file = join(folder, "dns.json");
    await writeFile(file, "{}");
    const { getPlatform, getSellers } = await start({
      XVOIS_PUBLIC_URL: "http://localhost:3000",
      XVOIS_ALLOW_LOOPBACK_SITES: "true",
      XVOIS_TEST_DNS_FILE: file,
    });
    const { sites } = getPlatform();
    const ana = person("ana", Date.now());
    const preview = await sites.preview({ url: siteUrl, client: "local" });
    const { domain, claim } = await sites.create(ana, preview.id);
    expect(domain).toBe("shop.localhost");
    await writeFile(file, JSON.stringify({ [claim.dns.name]: [claim.dns.value] }));
    await sites.approve(ana, domain, everything(await sites.verify(ana, domain, "dns-txt")));
    await sites.publish(ana, domain);
    const seller = await getSellers().find(domain);
    expect(seller?.approved().pages[0]?.text).toContain("Monday");
  });

  it("keeps the key that a seller publishes itself for the first owner of its domain, and for nobody after that", async () => {
    const { privateKey } = createTestKey();
    const { getPlatform, getSellers } = await start({
      XVOIS_PUBLIC_URL: "http://localhost:3000",
      XVOIS_QUOTE_KEY_DOMAIN: "acmemail.example",
      XVOIS_QUOTE_SIGNING_KEY: privateKey,
      XVOIS_QUOTE_KEY_ID: "published-key",
      XVOIS_SELLER_MASTER_KEY: MASTER_KEY,
    });
    const w = world();
    await w.goLive();
    const live = await w.sites.live.find(SHOP);
    const find = vi.spyOn(getPlatform().siteTools.live, "find");
    find.mockResolvedValue({ ...live, host: "acmemail.example", epoch: 1 } as never);
    expect((await getSellers().find("acmemail.example"))?.key).toEqual({ privateKey, keyId: "published-key" });
    find.mockResolvedValue({ ...live, host: "acmemail.example", epoch: 2 } as never);
    expect((await getSellers().find("acmemail.example"))?.key).toEqual(deriveSellerKey(MASTER_KEY, "acmemail.example#2"));
    find.mockResolvedValue(undefined);
    expect(await getSellers().find("acmemail.example")).toBeUndefined();
  });

  it("ships no seller, so the owner of a website decides what its agent says", async () => {
    const shipped = createSellerDirectory({ root: join(process.cwd(), "deploy/sellers") });
    expect(await shipped.live()).toEqual([]);
  });

  it("does not read sites on this computer without the aid", async () => {
    const { getPlatform } = await start({ XVOIS_PUBLIC_URL: "http://localhost:3000" });
    await expect(getPlatform().sites.preview({ url: siteUrl, client: "local" })).rejects.toMatchObject({ code: "INVALID_URL" });
  });

  it.each([
    ["XVOIS_ALLOW_LOOPBACK_SITES", "true"],
    ["XVOIS_TEST_DNS_FILE", "dns.json"],
  ])("refuses %s on a public server", async (name, value) => {
    const { getPlatform, getSellers } = await start({ XVOIS_PUBLIC_URL: "https://xvois.com", [name]: value });
    expect(() => getPlatform()).toThrow("only works in tests");
    expect(() => getSellers()).toThrow("only works in tests");
  });

  it("serves the sellers from files on a server without a store", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { getSellers } = await start({ XVOIS_PUBLIC_URL: "https://xvois.com", K_SERVICE: "xvois", XVOIS_STORE: "" });
    expect(await getSellers().live()).toEqual([]);
    expect(await getSellers().find(SHOP)).toBeUndefined();
    expect(log).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });

  it("keeps the directory of files as it was", async () => {
    const directory = createSellerDirectory({ root: folder });
    expect(await directory.live()).toEqual([]);
  });
});
