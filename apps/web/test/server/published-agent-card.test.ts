import { describe, expect, it } from "vitest";
import { checkPublishedAgentCard } from "../../lib/server/published-agent-card";

const seller = "shop.example";
const endpoint = "https://xvois.com/agents/shop.example/a2a";

describe("a seller's published Agent Card", () => {
  it.each([
    { url: endpoint, skills: [{ id: "search_offers" }], status: 200, ready: true },
    { url: endpoint, skills: [{ id: "ask" }], status: 200, ready: false },
    { url: endpoint + "-old", skills: [{ id: "search_offers" }], status: 200, ready: false },
    { url: endpoint, skills: [{ id: "search_offers" }], status: 404, ready: false },
  ])("checks a card pointing to $url with HTTP $status", async ({ url, skills, status, ready }) => {
    const result = await checkPublishedAgentCard(seller, endpoint, {
      resolver: async () => ["93.184.216.34"],
      fetchImpl: async (input) => {
        expect(input).toBe("https://shop.example/.well-known/agent-card.json");
        return {
          url: input,
          status,
          headers: new Headers({ "content-type": "application/json" }),
          text: async () => JSON.stringify({ supportedInterfaces: [{ url, protocolBinding: "JSONRPC", protocolVersion: "1.0" }], skills }),
        };
      },
    });
    expect(result).toEqual({ ready });
  });
});
