import { describe, expect, it, vi } from "vitest";
import { comparisonPeer } from "../../lib/server/comparison-peer";

const host = "https://seller.example";
const signal = new AbortController().signal;

function reply(url: string, payload: unknown) {
  return { url, status: 200, headers: new Headers({ "Content-Type": "application/json" }), text: async () => JSON.stringify(payload) };
}

describe("remote seller comparison", () => {
  it("discovers the advertised A2A endpoint and sends only catalog and quote fields", async () => {
    const fetchImpl = vi.fn(async (url: string, init: { body?: string | Uint8Array }) => {
      if (!init.body) {
        return reply(url, { supportedInterfaces: [{ url: `${host}/a2a`, protocolBinding: "JSONRPC", protocolVersion: "1.0" }] });
      }
      const { id, params } = JSON.parse(String(init.body));
      return reply(url, { jsonrpc: "2.0", id, result: { message: { parts: [{ data: params.message.parts[0].data }] } } });
    });
    const peer = await comparisonPeer("seller.example", signal, { fetchImpl, resolver: async () => ["93.184.215.14"] });
    expect(await peer.search({ billingUnit: "once", offerIds: ["start"], limit: 1 })).toEqual({
      action: "search_offers",
      billingUnit: "once",
      offerIds: ["start"],
      limit: 1,
    });
    expect(await peer.quote({ offerId: "start", request: { quantity: 2 } })).toEqual({
      action: "request_quote",
      offerId: "start",
      request: { quantity: 2 },
    });
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([`${host}/.well-known/agent-card.json`, `${host}/a2a`, `${host}/a2a`]);
  });

  it("refuses a card that changes the destination origin", async () => {
    const fetchImpl = vi.fn(async (url: string) =>
      reply(url, { supportedInterfaces: [{ url: "https://different.example/a2a", protocolBinding: "JSONRPC", protocolVersion: "1.0" }] }),
    );
    await expect(comparisonPeer("seller.example", signal, { fetchImpl, resolver: async () => ["93.184.215.14"] })).rejects.toThrow(
      /same-origin/,
    );
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});
