import { createServer } from "node:http";
import { verifyQuote } from "@xvois/trust";
import { SendMessageRequest } from "@a2a-js/sdk";
import { ClientFactory, ClientFactoryOptions, DefaultAgentCardResolver, JsonRpcTransportFactory } from "@a2a-js/sdk/client";
import { describe, expect, inject, it } from "vitest";
import { comparisonPeer } from "../lib/server/comparison-peer.js";
import { createOfferComparison } from "../lib/server/offer-comparison.js";
import { OTHER_SELLER } from "../test/seller-fixture.js";

const baseUrl = inject("baseUrl");

// Keep the simulated agent separate from the browser visitors on the shared local test server.
const agentFetch: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  headers.set("x-forwarded-for", "198.51.100.200");
  return fetch(input, { ...init, headers });
};

const clientFactory = new ClientFactory(
  ClientFactoryOptions.createFrom(ClientFactoryOptions.default, {
    cardResolver: new DefaultAgentCardResolver({ fetchImpl: agentFetch }),
    transports: [new JsonRpcTransportFactory({ fetchImpl: agentFetch })],
  }),
);

describe("seller agents on the built site", () => {
  it("lets the official A2A client find an agent and ask it in plain text", async () => {
    const { agents } = (await (await agentFetch(`${baseUrl}/agents`)).json()) as { agents: Array<{ domain: string; card: string }> };
    expect(agents.map((agent) => agent.domain)).toEqual(["acmemail.example", OTHER_SELLER]);
    const client = await clientFactory.createFromUrl(agents[0]?.card ?? "", "");
    const answer = await client.sendMessage(
      SendMessageRequest.fromJSON({
        message: { messageId: "m1", role: "ROLE_USER", parts: [{ text: "Berapa harga paket Start?", mediaType: "text/plain" }] },
      }),
    );
    expect(JSON.stringify(answer)).toContain("IDR 99,000");
  });

  it.each([
    { domain: "acmemail.example", amount: 99_000, currency: "IDR" },
    { domain: OTHER_SELLER, amount: 1_999, currency: "USD" },
  ])("discovers $domain from its domain, filters prices, and verifies a signed quote", async ({ domain, amount, currency }) => {
    const published = await agentFetch(`${baseUrl}/agents/${domain}/agent-card.json`);
    expect(published.ok).toBe(true);
    const card = await published.text();
    const merchant = createServer((request, response) => {
      if (request.url !== "/.well-known/agent-card.json") {
        response.writeHead(404).end();
        return;
      }
      response.writeHead(200, { "content-type": "application/json" }).end(card);
    });
    await new Promise<void>((ready) => merchant.listen(0, "127.0.0.1", ready));
    try {
      const address = merchant.address();
      if (!address || typeof address === "string") throw new Error("Merchant fixture has no port");
      const merchantOrigin = `http://127.0.0.1:${address.port}`;
      const client = await clientFactory.createFromUrl(merchantOrigin);
      async function send(data: Record<string, unknown>) {
        const answer = await client.sendMessage(
          SendMessageRequest.fromJSON({
            message: { messageId: crypto.randomUUID(), role: "ROLE_USER", parts: [{ data, mediaType: "application/json" }] },
          }),
        );
        if (!("parts" in answer)) throw new Error("The seller returned a task instead of a message.");
        const content = answer.parts.find((part) => part.content?.$case === "data")?.content;
        if (content?.$case !== "data") throw new Error("The seller returned no structured result.");
        return content.value as Record<string, unknown>;
      }

      const search = await send({ action: "search_offers", query: "start", maxUnitPrice: { amount, currency } });
      expect(search).toMatchObject({ offers: [{ id: "offer_start" }] });
      const narrower = await send({ action: "search_offers", query: "start", maxUnitPrice: { amount: amount - 1, currency } });
      expect(narrower).toMatchObject({ offers: [] });
      const selected = await send({ action: "search_offers", offerIds: ["offer_grow"], limit: 1 });
      expect(selected).toMatchObject({ offers: [{ id: "offer_grow" }], matched: 1 });
      expect(await send({ action: "check_availability", offerId: "offer_start" })).toMatchObject({
        availability: { state: "unknown", basis: "catalog_snapshot" },
      });
      const { quote } = await send({ action: "request_quote", offerId: "offer_start" });
      const { keys } = (await (await agentFetch(`${baseUrl}/agents/${domain}/keys.json`)).json()) as {
        keys: Array<{ publicKey: string }>;
      };
      expect(verifyQuote(quote, { publicKey: keys[0]?.publicKey, expected: { domain } }).valid).toBe(true);
    } finally {
      await new Promise<void>((closed, fail) => merchant.close((error) => (error ? fail(error) : closed())));
    }
  });

  it("publishes the key that signs its quotes, and nothing for an unknown domain", async () => {
    const response = await agentFetch(`${baseUrl}/agents/acmemail.example/keys.json`);
    expect(response.ok).toBe(true);
    const keys = (await response.json()) as { keys: Array<{ publicKey: string }> };
    expect(keys.keys[0]?.publicKey).toBe(inject("sellerKey"));
    expect((await agentFetch(`${baseUrl}/agents/example.com/agent-card.json`)).status).toBe(404);
  });

  it("compares a seller through independent A2A transport without revealing or signaling the buyer's budget", async () => {
    const origin = "https://acmemail.example";
    const endpoint = `${baseUrl}/agents/acmemail.example`;
    const seen: unknown[] = [];
    const connectPeer: typeof comparisonPeer = (domain, signal) =>
      comparisonPeer(domain, signal, {
        resolver: async () => ["93.184.215.14"],
        fetchImpl: async (url, init) => {
          if (url === `${origin}/.well-known/agent-card.json`) {
            const response = await agentFetch(`${endpoint}/agent-card.json`);
            const body = JSON.stringify(await response.json()).replaceAll(`${endpoint}/a2a`, `${origin}/a2a`);
            return { url, status: response.status, headers: response.headers, text: async () => body };
          }
          let response: Response;
          if (url === `${origin}/a2a` && typeof init.body === "string") {
            const { params } = JSON.parse(init.body);
            seen.push(params.message.parts[0].data);
            response = await agentFetch(`${endpoint}/a2a`, { method: "POST", headers: init.headers, body: init.body });
          } else if (url === `${origin}/.well-known/xvois-keys.json`) {
            response = await agentFetch(`${endpoint}/keys.json`);
          } else throw new Error("Unexpected seller request");
          return { url, status: response.status, headers: response.headers, text: () => response.text() };
        },
      });
    const peer = await connectPeer("acmemail.example", new AbortController().signal);
    const catalog = (await peer.search({
      billingUnit: "once",
      offerIds: ["offer_start"],
      limit: 1,
    })) as { offers: Array<{ description: string }> };
    const configuredOffer = { offerId: "offer_start", description: catalog.offers[0]!.description, emailsPerPack: 1_000, maxPacks: 1 };
    const compare = createOfferComparison({
      pilot: [
        { domain: "acmemail.example", remote: true, offers: [configuredOffer] },
        { domain: OTHER_SELLER, offers: [configuredOffer] },
      ],
      agents: { actions: async () => undefined, keys: async () => undefined },
      connectPeer,
    });
    const query = { emails: 1000, period: "once" as const, currency: "IDR" };
    seen.length = 0;
    const low = await compare({ ...query, maxTotal: 40_000 });
    const requests = seen.splice(0);
    const high = await compare({ ...query, maxTotal: 120_000 });
    expect(seen).toEqual(requests);
    expect(seen).toEqual([
      { action: "search_offers", billingUnit: "once", offerIds: ["offer_start"], limit: 1 },
      { action: "request_quote", offerId: "offer_start", request: { quantity: 1 } },
    ]);
    expect([...low.firm, ...low.estimates]).toHaveLength(0);
    expect([...high.firm, ...high.estimates]).toMatchObject([
      { domain: "acmemail.example", quote: { totals: { total: { currency: "IDR" } } } },
    ]);
  });

  it("names every agent in the site map, and robots.txt leads there", async () => {
    const robots = await (await fetch(`${baseUrl}/robots.txt`)).text();
    expect(robots).toMatch(/^Sitemap: https?:\/\/\S+\/sitemap\.xml$/m);
    const map = await fetch(`${baseUrl}/sitemap.xml`);
    expect(map.headers.get("content-type")).toContain("xml");
    const xml = await map.text();
    for (const domain of ["acmemail.example", OTHER_SELLER]) expect(xml).toContain(`/agents/${domain}</loc>`);
  });
});
