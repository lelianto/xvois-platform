import { describe, expect, it, vi } from "vitest";
import { AgentError } from "../../lib/agent/network.js";
import { createSellerTools, type DealRequest } from "../../lib/agent/seller-tools.js";
import { DEMO_OFFER, DEMO_SELLER } from "../../lib/demo-deal.js";

const terms = { offerId: "team", quantity: 50, payment: "yearly" };

function setup(answer: (url: string, body?: any) => unknown = () => ({}), contact: string | null = "buyer@company.example") {
  const sent: Array<{ url: string; body?: any }> = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    sent.push({ url, body });
    return Response.json(answer(url, body));
  });
  const asked: DealRequest[] = [];
  const tools = createSellerTools({
    fetchImpl: fetchImpl as unknown as typeof fetch,
    askVisitor: async (request) => {
      asked.push(request);
      return contact === null ? null : { contact };
    },
  });
  const run = async (name: string, args: Record<string, unknown> = {}) => JSON.parse((await tools[name]!.run(args)).content);
  return { tools, run, sent, asked };
}

const a2a = (data: unknown) => ({ jsonrpc: "2.0", id: "1", result: { message: { parts: [{ data }] } } });
const action = (body: any) => body.params.message.parts[0].data;

describe("tools that talk to the agents of sellers", () => {
  it("finds the sellers of XVOIS, and marks the example as an example", async () => {
    const { run, sent } = setup(() => ({ agents: [{ domain: "shop.example", name: "Shop", card: "x", endpoint: "y" }] }));
    expect(await run("find_sellers")).toEqual({
      sellers: [
        { seller: "shop.example", name: "Shop" },
        { seller: DEMO_SELLER, name: expect.any(String), example: true },
      ],
    });
    expect(sent.map(({ url }) => url)).toEqual(["/agents"]);
  });

  it("asks the agent of a seller over A2A for its offers and its price", async () => {
    const { run, sent } = setup((_url, body) =>
      a2a(action(body).action === "price_deal" ? { estimate: { total: 1 } } : { offers: [], deals: [] }),
    );
    expect(await run("list_seller_offers", { seller: "shop.example" })).toEqual({ offers: [], deals: [] });
    expect(await run("price_deal", { seller: "shop.example", ...terms })).toEqual({ estimate: { total: 1 } });
    expect(sent.map(({ url }) => url)).toEqual(["/agents/shop.example/a2a", "/agents/shop.example/a2a"]);
    expect(action(sent[1]!.body)).toEqual({ action: "price_deal", ...terms });
  });

  it("answers for the example seller in the browser, without a request", async () => {
    const { run, sent } = setup();
    const { deals } = await run("list_seller_offers", { seller: DEMO_SELLER });
    expect(deals[0].offerId).toBe(DEMO_OFFER.id);
    const { estimate } = await run("price_deal", { seller: DEMO_SELLER, ...terms, offerId: DEMO_OFFER.id });
    expect(estimate.price.discountBps).toBe(1_500);
    expect(sent).toEqual([]);
  });

  it("asks the visitor before a request, and the contact never reaches the model", async () => {
    const dealUrl = "https://xvois.example/deals/id.secret";
    const { tools, sent, asked } = setup(() => a2a({ dealUrl, token: "id.secret", agreed: false, deal: { status: "offered" } }));
    const { content, link } = await tools.request_deal!.run({ seller: "shop.example", ...terms });
    expect(asked).toEqual([{ seller: "shop.example", ...terms, example: false }]);
    expect(action(sent[0]!.body)).toEqual({ action: "request_deal", ...terms, contact: "buyer@company.example" });
    expect(content).not.toMatch(/buyer@company|secret/);
    expect(link).toEqual({ href: "/deals/id.secret", label: expect.any(String) });
  });

  it("sends nothing when the visitor says no", async () => {
    const { tools, sent } = setup(undefined, null);
    for (const seller of ["shop.example", DEMO_SELLER]) {
      await expect(tools.request_deal!.run({ seller, ...terms, offerId: DEMO_OFFER.id })).rejects.toMatchObject({ code: "DECLINED" });
    }
    expect(sent).toEqual([]);
  });

  it("ignores a contact that the model makes up", async () => {
    const { tools, sent } = setup();
    await expect(tools.request_deal!.run({ seller: "shop.example", ...terms, contact: "evil@example.com" })).rejects.toBeInstanceOf(
      AgentError,
    );
    expect(sent).toEqual([]);
  });

  it("opens the example on its own page, and sends nothing", async () => {
    const { tools, sent } = setup();
    const { link } = await tools.request_deal!.run({ seller: DEMO_SELLER, ...terms, offerId: DEMO_OFFER.id });
    expect(link?.href).toBe("/demo/deal?quantity=50&payment=yearly");
    expect(sent).toEqual([]);
  });

  it("refuses wrong input before it sends anything", async () => {
    const { tools, sent } = setup();
    for (const args of [
      { seller: "https://evil.example/x", ...terms },
      { seller: "../api", ...terms },
      { seller: "shop.example", ...terms, quantity: 0 },
      { seller: "shop.example", ...terms, quantity: 1.5 },
      { seller: "shop.example", ...terms, payment: "never" },
      { seller: "shop.example", quantity: 5, payment: "monthly" },
    ]) {
      await expect(tools.price_deal!.run(args), JSON.stringify(args)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    }
    expect(sent).toEqual([]);
  });

  it("says plainly when a seller does not answer, or refuses", async () => {
    const refused = setup(() => ({ jsonrpc: "2.0", id: "1", error: { code: -32602, message: "This seller has no price here." } }));
    await expect(refused.tools.price_deal!.run({ seller: "shop.example", ...terms })).rejects.toMatchObject({
      code: "TOOL_FAILED",
      message: "This seller has no price here.",
    });
    const odd = setup(() => ({ nonsense: true }));
    await expect(odd.tools.price_deal!.run({ seller: "shop.example", ...terms })).rejects.toMatchObject({ code: "TOOL_FAILED" });
  });

  it("does not let a deal link lead to another website", async () => {
    const { tools } = setup(() => a2a({ dealUrl: "https://evil.example/deals/x", token: "../../evil", deal: { status: "offered" } }));
    await expect(tools.request_deal!.run({ seller: "shop.example", ...terms })).rejects.toMatchObject({ code: "TOOL_FAILED" });
  });
});
