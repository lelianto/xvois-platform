import { describe, expect, it } from "vitest";
import { discoverSite, readAgentCard } from "../src/index.js";

const CARD_URL = "https://site.example/.well-known/agent-card.json";
const skills = [{ id: "rooms", name: "Rooms", description: "Finds rooms." }];

const V1 = {
  name: "Harbor",
  version: "2.0.0",
  supportedInterfaces: [
    { url: "https://site.example/grpc", protocolBinding: "GRPC", protocolVersion: "1.0" },
    { url: "https://site.example/a2a", protocolBinding: "JSONRPC", protocolVersion: "1.0" },
  ],
  skills,
};
const V03 = { name: "Harbor", protocolVersion: "0.3.0", url: "https://site.example/rpc", preferredTransport: "JSONRPC", skills };

describe("readAgentCard", () => {
  it("reads 1.0 and 0.3 cards into one shape", () => {
    expect(readAgentCard(V1, CARD_URL)).toEqual({
      name: "Harbor",
      protocolVersion: "1.0",
      endpointUrl: "https://site.example/a2a",
      binding: "JSONRPC",
      sameOrigin: true,
      skills,
    });
    expect(readAgentCard(V03, CARD_URL)).toMatchObject({
      protocolVersion: "0.3.0",
      endpointUrl: "https://site.example/rpc",
      binding: "JSONRPC",
    });
  });

  it("prefers 1.0 when a card serves both versions", () => {
    const both = {
      ...V03,
      supportedInterfaces: [
        { url: "https://site.example/old", protocolBinding: "JSONRPC", protocolVersion: "0.3" },
        { url: "https://site.example/new", protocolBinding: "JSONRPC", protocolVersion: "1.0" },
      ],
    };
    expect(readAgentCard(both, CARD_URL)).toMatchObject({ protocolVersion: "1.0", endpointUrl: "https://site.example/new" });
  });

  it("finds JSON-RPC in the extra interfaces of a 0.3 card", () => {
    const card = {
      ...V03,
      url: "https://site.example/grpc",
      preferredTransport: "GRPC",
      additionalInterfaces: [{ url: "https://site.example/rpc", transport: "JSONRPC" }],
    };
    expect(readAgentCard(card, CARD_URL)).toMatchObject({ endpointUrl: "https://site.example/rpc", binding: "JSONRPC" });
  });

  it("still reads an old card without version or address, and marks a foreign endpoint", () => {
    expect(readAgentCard({ name: "Harbor", skills }, CARD_URL)).toEqual({ name: "Harbor", protocolVersion: "unknown", skills });
    expect(readAgentCard({ ...V03, url: "https://other.example/rpc" }, CARD_URL)?.sameOrigin).toBe(false);
  });

  it("rejects what is not a card", () => {
    for (const value of [
      null,
      [],
      { name: "x" },
      { skills },
      { ...V1, supportedInterfaces: [] },
      { ...V1, supportedInterfaces: "x" },
      { ...V1, supportedInterfaces: [{ url: "javascript:alert(1)", protocolBinding: "JSONRPC", protocolVersion: "1.0" }] },
    ]) {
      expect(readAgentCard(value, CARD_URL)).toBeUndefined();
    }
  });
});

describe("Agent Card discovery", () => {
  it.each([
    [V1, "1.0", "https://site.example/a2a"],
    [V03, "0.3.0", "https://site.example/rpc"],
  ])("maps the skills of card %#", async (card, protocolVersion, endpointUrl) => {
    const result = await discoverSite({
      startUrl: "https://site.example/",
      pages: [],
      options: {
        fetch: {
          resolver: async () => ["93.184.216.34"],
          fetchImpl: async (url) => ({
            url,
            status: url === CARD_URL ? 200 : 404,
            headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? "application/json" : null) },
            text: async () => JSON.stringify(card),
          }),
        },
      },
    });
    const capability = result.capabilities.find((item) => item.id === "a2a_rooms");
    expect(capability?.execution.params).toEqual({ agentCardUrl: CARD_URL, skillId: "rooms", protocolVersion, endpointUrl });
    expect(result.report.adapters.find((item) => item.status === "ok" && item.adapter === "well-known.agent-card")?.detail).toBe(
      `Agent Card "Harbor" (A2A ${protocolVersion}) with 1 mapped skills.`,
    );
  });
});
