import { type BuyerDeal, createDeals, type DealEstimate, type DealOffer, type Deals } from "@xvois/onboarding";
import { type Quote, verifyQuote } from "@xvois/trust";
import { describe, expect, it, vi } from "vitest";
import { everything, person, SHOP, world } from "../../../../packages/onboarding/test/world.js";
import { createSellerAgents } from "../../lib/server/agents.js";
import { createCommerce } from "../../lib/server/commerce.js";
import { signDealsWith } from "../../lib/server/deals.js";
import { createCommerceHttp } from "../../lib/server/http.js";
import { deriveSellerKey, type SellerDirectory, withPublishedSites } from "../../lib/server/sellers.js";

const SITE = "https://xvois.com";
const MASTER_KEY = Buffer.alloc(32, 7).toString("base64");
const none: SellerDirectory = { find: async () => undefined, live: async () => [] };
const TEAM = { kind: "price" as const, title: "Team plan", amount: 10_000, currency: "USD", period: "month" as const };
const DEAL_ACTIONS = ["price_deal", "request_deal", "get_deal"];

/** What the actions answer. Each test reads only what its action sends. */
interface Sent {
  estimate: DealEstimate;
  deal: BuyerDeal;
  quote: Quote;
  token: string;
  dealUrl: string;
  agreed: boolean;
  deals: DealOffer[];
}

async function setup(options: { rule?: boolean; on?: boolean } = {}) {
  const w = world();
  await w.goLive("ana", [TEAM]);
  const errors: unknown[] = [];
  const sellers = withPublishedSites(none, { sites: () => w.sites.live, keyFor: (name) => deriveSellerKey(MASTER_KEY, name) });
  const deals = createDeals({
    store: w.store,
    live: w.sites.live,
    audit: w.audit,
    mailer: { send: async (mail) => void w.mails.push(mail) },
    contactOf: async (id) => `${id}@mail.example`,
    publicUrl: SITE,
    now: () => w.clock.now,
    sign: signDealsWith(sellers),
  });
  async function saveRuleOf(account: string, domain: string) {
    const offerId = (await deals.list(person(account), domain)).offers.find(({ title }) => title === "Team plan")?.offerId ?? "";
    const rule = { offerId, unit: "user", volume: [], yearlyBps: 1_000, maxDiscountBps: 1_500, maxQuantity: 500 };
    if (options.rule !== false) await deals.saveRule(person(account), domain, rule);
    return offerId;
  }
  const offerId = await saveRuleOf("ana", SHOP);
  const commerce = createCommerce({ sellers, now: () => w.clock.now });
  const switched: { deals?: Deals } = options.on === false ? {} : { deals };
  const agents = createSellerAgents({ sellers, commerce, siteUrl: SITE, deals: () => switched.deals });
  const http = createCommerceHttp({ commerce, agents, siteUrl: SITE, onError: (error) => errors.push(error) });

  /** As another company's agent sends it. */
  async function send(data: Record<string, unknown>, client = "1.1.1.1", domain: string = SHOP) {
    const body = {
      jsonrpc: "2.0",
      id: 1,
      method: "SendMessage",
      params: { message: { messageId: crypto.randomUUID(), role: "ROLE_USER", parts: [{ data }] } },
    };
    const headers = { "content-type": "application/json", "A2A-Version": "1.0", "x-forwarded-for": client };
    const response = await http.agents.a2a(new Request(SITE, { method: "POST", headers, body: JSON.stringify(body) }), domain);
    const answer = await response.json();
    const parts: Array<{ text?: string; data?: Sent }> = answer.result?.message?.parts ?? [];
    return {
      text: parts.find((part) => part.text)?.text ?? "",
      data: parts.find((part) => part.data)?.data ?? ({} as Sent),
      error: answer.error as { code: number; message: string } | undefined,
    };
  }
  const skills = async () => ((await agents.card(SHOP))?.skills ?? []).map(({ id }) => id);
  return { ...w, deals, agents, send, skills, offerId, saveRuleOf, errors, switched };
}

describe("deals for other agents", () => {
  it("price the same terms like the page, and say which terms reach a target", async () => {
    const { send, deals, offerId } = await setup();
    const { data } = await send({ action: "price_deal", offerId, quantity: 40, target: 9_000 });
    const page = await deals.estimate({ domain: SHOP, offerId, terms: { quantity: 40, payment: "monthly" }, target: 9_000 });
    expect(data.estimate).toEqual(JSON.parse(JSON.stringify(page)));
    expect(data.estimate.better[0]).toMatchObject({ payment: "yearly", reachesTarget: true, price: { total: { amount: 4_320_000 } } });
  });

  it("open a signed deal that only the person behind the address can agree to", async () => {
    const { send, deals, offerId, agents, clock } = await setup();
    const { data, text } = await send({ action: "request_deal", offerId, quantity: 40, payment: "yearly", contact: "buyer@team.example" });
    expect(data).toMatchObject({ deal: { status: "offered", price: { total: { amount: 4_320_000 } } }, agreed: false });
    expect(data.dealUrl).toBe(`${SITE}/deals/${data.token}`);
    expect(text).toMatch(/person/i);
    const { keys } = (await agents.keys(SHOP)) as { keys: Array<{ publicKey: string }> };
    const publicKey = keys[0]?.publicKey ?? "";
    expect(verifyQuote(data.quote, { publicKey, now: new Date(clock.now), expected: { domain: SHOP } })).toMatchObject({ valid: true });

    const wrong = await send({ action: "get_deal", token: data.token, do: "accept" });
    expect(wrong.error?.message).toMatch(/Invalid fields/);
    expect((await deals.read(data.token)).deal.status).toBe("offered");
    await deals.change(data.token, { do: "accept", total: 4_320_000 });
    expect((await send({ action: "get_deal", token: data.token })).data).toMatchObject({ agreed: true, deal: { status: "accepted" } });
  });

  it("bring a request above the rules to the owner, and show the payment link of an agreed deal", async () => {
    const { send, deals, offerId, mails } = await setup();
    const { data } = await send({ action: "request_deal", offerId, quantity: 600, contact: "+62 812 3456 7890" });
    expect(data).toMatchObject({ deal: { status: "asked", decidedBy: "nobody" }, agreed: false });
    expect(data).not.toHaveProperty("quote");
    expect(mails.at(-1)?.subject).toMatch(/waits for your price/);
    const id = (await deals.list(person(), SHOP)).deals[0]?.id ?? "";
    await deals.decide(person(), SHOP, id, { do: "offer", discountBps: 2_000 });
    await deals.change(data.token, { do: "accept", total: 4_800_000 });
    await deals.decide(person(), SHOP, id, { do: "payLink", url: "https://pay.example/link/abc" });
    expect((await send({ action: "get_deal", token: data.token })).data.deal).toMatchObject({ payLink: "https://pay.example/link/abc" });
  });

  it("are listed next to the prices they are for", async () => {
    const { send, offerId, skills } = await setup();
    expect(await skills()).toEqual(expect.arrayContaining(DEAL_ACTIONS));
    expect((await send({ action: "list_offers" })).data.deals).toEqual([
      { offerId, title: "Team plan", unit: "user", monthly: true, yearly: true, maxQuantity: 500 },
    ]);
  });

  it("are not there while deals are off, or without a rule of the owner", async () => {
    for (const options of [{ on: false }, { rule: false }]) {
      const { send, skills, offerId } = await setup(options);
      for (const action of DEAL_ACTIONS) expect(await skills()).not.toContain(action);
      expect((await send({ action: "list_offers" })).data).not.toHaveProperty("deals");
      expect((await send({ action: "price_deal", offerId, quantity: 1 })).error).toBeTruthy();
    }
  });

  it("keep the limits for each visitor, and explain a wrong request", async () => {
    const { send, offerId, errors } = await setup();
    const request = { action: "request_deal", offerId, quantity: 1, contact: "buyer@team.example" };
    for (let index = 0; index < 5; index += 1) expect((await send(request)).error).toBeUndefined();
    expect((await send(request)).error?.message).toMatch(/many requests/);
    expect((await send(request, "2.2.2.2")).error).toBeUndefined();
    expect((await send({ ...request, contact: "call me" }, "3.3.3.3")).error?.message).toMatch(/email address or a phone/);
    expect((await send({ action: "price_deal", offerId: "other", quantity: 1 })).error?.message).toMatch(/no price here/);
    expect((await send({ action: "get_deal", token: "x.y" })).error?.message).toMatch(/no deal/);
    expect(errors).toEqual([]);
  });

  it("do not open the deal of another seller", async () => {
    const { send, offerId, web, setUp, dns, service, saveRuleOf } = await setup();
    const { data } = await send({ action: "request_deal", offerId, quantity: 1, contact: "buyer@team.example" });
    web.set("https://other.example/", web.get("https://shop.example/")!);
    await setUp("bob", "https://other.example");
    const { claim } = await service.get(person("bob"), "other.example");
    dns.set(claim.dns.name, [claim.dns.value]);
    const proven = await service.verify(person("bob"), "other.example", "dns-txt");
    await service.approve(person("bob"), "other.example", everything(proven, [TEAM]));
    await service.publish(person("bob"), "other.example");
    await saveRuleOf("bob", "other.example");
    expect((await send({ action: "get_deal", token: data.token }, "1.1.1.1", "other.example")).error?.message).toMatch(/no deal/);
    expect((await send({ action: "get_deal", token: data.token })).data.deal.status).toBe("offered");
  });

  it("keeps answering questions when the deals cannot be read", async () => {
    const { switched, deals, skills, send } = await setup();
    const problem = vi.spyOn(console, "error").mockImplementation(() => undefined);
    switched.deals = { ...deals, offers: () => Promise.reject(new Error("The store is away")) };
    expect(await skills()).toContain("list_offers");
    expect(await skills()).not.toContain("price_deal");
    expect((await send({ action: "list_offers" })).error).toBeUndefined();
    expect(problem).toHaveBeenCalled();
    problem.mockRestore();
  });
});
