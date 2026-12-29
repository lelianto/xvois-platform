import type { BuyerDeal, OwnerDeals } from "@xvois/onboarding";
import { type Quote, verifyQuote } from "@xvois/trust";
import { describe, expect, it } from "vitest";
import { person, SHOP, world } from "../../../../packages/onboarding/test/world.js";
import { createApi } from "../../lib/server/api.js";
import { createDealsHttp, dealsOn, signDealsWith } from "../../lib/server/deals.js";
import { deriveSellerKey, publicKeyOf, type SellerDirectory, withPublishedSites } from "../../lib/server/sellers.js";
import { createDeals } from "@xvois/onboarding";

const ORIGIN = "https://xvois.com";
const MASTER_KEY = Buffer.alloc(32, 7).toString("base64");
const none: SellerDirectory = { find: async () => undefined, live: async () => [] };
const TEAM = { kind: "price" as const, title: "Team plan", amount: 10_000, currency: "USD", period: "month" as const };

async function setup(options: { key?: boolean } = {}) {
  const w = world();
  await w.goLive("ana", [TEAM]);
  const who = { account: "ana" };
  const errors: unknown[] = [];
  const names: string[] = [];
  const sellers = withPublishedSites(none, {
    sites: () => w.sites.live,
    keyFor: (name) => {
      names.push(name);
      return options.key === false ? undefined : deriveSellerKey(MASTER_KEY, name);
    },
  });
  const deals = createDeals({
    store: w.store,
    live: w.sites.live,
    audit: w.audit,
    mailer: { send: async (mail) => void w.mails.push(mail) },
    contactOf: async (id) => `${id}@mail.example`,
    publicUrl: ORIGIN,
    now: () => w.clock.now,
    sign: signDealsWith(sellers),
  });
  const api = createApi({
    publicUrl: ORIGIN,
    sessions: {
      read: async () =>
        who.account
          ? {
              account: { id: who.account, email: "a@mail.example", createdAt: "2026-12-24T08:00:00.000Z" },
              actor: person(who.account, w.clock.now),
            }
          : undefined,
    },
    onError: (error) => errors.push(error),
  });
  const http = createDealsHttp({ api, deals });
  const send = (method: string, body?: unknown, headers: Record<string, string> = {}) =>
    new Request(`${ORIGIN}/api/deals`, {
      method,
      headers: { origin: ORIGIN, "content-type": "application/json", "x-forwarded-for": "1.1.1.1", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const { offers } = await deals.list(person(), SHOP);
  const offerId = offers.find(({ title }) => title === "Team plan")?.offerId ?? "";
  const rule = { offerId, unit: "user", volume: [], yearlyBps: 1_000, maxDiscountBps: 1_500, maxQuantity: 500 };
  const request = { domain: SHOP, offerId, terms: { quantity: 40, payment: "yearly" } };
  return { ...w, http, send, who, errors, names, rule, request };
}

const read = async <T = object>(response: Response) => ({ status: response.status, ...((await response.json()) as T) });
type View = { deal: BuyerDeal; quote?: Quote; token: string };

describe("the routes of deals", () => {
  it("carry a request to a signed price that the key of the seller proves", async () => {
    const { http, send, rule, request, names, clock, who } = await setup();
    expect(await read(await http.saveRule(send("PUT", rule), SHOP))).toEqual({ status: 200, saved: true });
    who.account = "";
    expect(await read(await http.price(send("POST", request)))).toMatchObject({ status: 200, price: { total: { amount: 4_320_000 } } });
    const opened = await read<View>(await http.open(send("POST", { ...request, contact: "buyer@team.example" })));
    expect(opened).toMatchObject({ status: 200, deal: { status: "offered" } });
    expect(await read(await http.read(send("GET"), opened.token))).toMatchObject({ status: 200, deal: { seller: "Harbor Shop" } });
    const agreed = await read<View>(await http.change(send("POST", { do: "accept", total: 4_320_000 }), opened.token));
    expect(agreed).toMatchObject({ status: 200, deal: { status: "accepted" } });
    const publicKey = publicKeyOf(deriveSellerKey(MASTER_KEY, names[0] ?? "").privateKey);
    expect(verifyQuote(agreed.quote, { publicKey, now: new Date(clock.now), expected: { domain: SHOP } })).toMatchObject({ valid: true });

    who.account = "ana";
    const { deals } = await read<OwnerDeals>(await http.list(send("GET"), SHOP));
    expect(deals).toMatchObject([{ status: "accepted", buyer: { contact: "buyer@team.example" } }]);
    const won = await http.decide(send("POST", { step: { do: "won" }, seen: deals[0]?.updatedAt }), SHOP, deals[0]?.id ?? "");
    expect(await read(won)).toMatchObject({ status: 200, deal: { status: "won" } });
    expect(await read(await http.removeRule(send("DELETE", { offerId: rule.offerId }), SHOP))).toEqual({ status: 200, removed: true });
    expect((await http.price(send("POST", request))).status).toBe(404);
  });

  it("need a session for everything of the owner, and what the owner saw for a decision", async () => {
    const { http, send, who, rule } = await setup();
    expect((await http.decide(send("POST", { step: { do: "won" } }), SHOP, "x")).status).toBe(400);
    who.account = "bob";
    expect((await http.list(send("GET"), SHOP)).status).toBe(404);
    who.account = "";
    for (const response of [
      http.list(send("GET"), SHOP),
      http.saveRule(send("PUT", rule), SHOP),
      http.removeRule(send("DELETE", { offerId: "x" }), SHOP),
      http.decide(send("POST", { step: { do: "won" }, seen: "x" }), SHOP, "x"),
    ]) {
      expect((await response).status).toBe(401);
    }
  });

  it("refuse other origins, unknown fields and a wrong address", async () => {
    const { http, send, request } = await setup();
    const evil = { origin: "https://evil.example" };
    expect((await http.open(send("POST", { ...request, contact: "a@b.example" }, evil))).status).toBe(403);
    expect((await http.open(send("POST", { ...request, contact: "a@b.example", client: "9.9.9.9" }))).status).toBe(400);
    expect((await http.open(send("POST", { ...request, contact: "a@b.example", discountBps: 5_000 }))).status).toBe(400);
    expect((await http.read(send("GET"), "0".repeat(10))).status).toBe(404);
  });

  it("never show a price as signed when the seller has no key", async () => {
    const { http, send, rule, request, errors } = await setup({ key: false });
    await http.saveRule(send("PUT", rule), SHOP);
    expect((await http.open(send("POST", { ...request, contact: "a@b.example" }))).status).toBe(500);
    expect(errors).toHaveLength(1);
  });
});

it("is off until somebody turns it on", () => {
  expect([dealsOn({}), dealsOn({ XVOIS_DEALS: "" }), dealsOn({ XVOIS_DEALS: "false" }), dealsOn({ XVOIS_DEALS: "true" })]).toEqual([
    false,
    false,
    false,
    true,
  ]);
});
