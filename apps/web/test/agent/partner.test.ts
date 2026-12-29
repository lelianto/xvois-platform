import { describe, expect, it } from "vitest";
import { parsePartnerRef } from "../../lib/agent/network.js";
import { contactPartner } from "../../lib/agent/partner.js";
import { fakeFetch, NOW, PARTNER_NETWORK, PARTNER_OFFERS, PARTNER_ROUTES, type Route } from "./fixtures.js";

const REF = parsePartnerRef("https://acmemail.example/acmemail_example", "AcmeMail");

function contact(routes: Record<string, Route>, options: { allow?: boolean; peers?: string[]; ref?: typeof REF } = {}) {
  const asked: string[] = [];
  const net = fakeFetch(routes);
  const result = contactPartner({
    ref: options.ref ?? REF,
    allowedPeers: options.peers ?? ["https://acmemail.example"],
    askVisitor: async (ref) => {
      expect(net.calls, "nothing may leave before the answer").toHaveLength(0);
      asked.push(ref.origin);
      return options.allow ?? true;
    },
    fetchImpl: net.impl,
    now: () => NOW,
  });
  return { result, asked, calls: net.calls };
}

describe("partner site", () => {
  it("asks first, names the destination, then reads the three public files without credentials", async () => {
    const { result, asked, calls } = contact(PARTNER_ROUTES);
    const site = await result;
    expect(asked).toEqual(["https://acmemail.example"]);
    expect(calls.map((call) => call.url)).toEqual([
      "https://acmemail.example/agent-manifest.json",
      "https://acmemail.example/acmemail_example.network.json",
      "https://acmemail.example/.well-known/xvois-offers.json",
    ]);
    for (const { init } of calls) {
      expect(init).toMatchObject({ credentials: "omit", redirect: "error", referrerPolicy: "no-referrer", cache: "no-store" });
      expect(init?.headers).toBeUndefined();
    }
    expect(site.offers.map((offer) => offer.priceText)).toEqual(["IDR 99,000 per month"]);
    expect(site.network.frontMan).toBe("acmemail_example_assistant");
  });

  it("sends nothing when the visitor says no", async () => {
    const { result, calls } = contact(PARTNER_ROUTES, { allow: false });
    await expect(result).rejects.toMatchObject({ code: "DECLINED" });
    expect(calls).toHaveLength(0);
  });

  it("refuses a site outside allowed_peers without asking", async () => {
    const { result, asked, calls } = contact(PARTNER_ROUTES, { peers: ["https://other.example"] });
    await expect(result).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    expect(asked).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it("says so when the partner's files are missing and returns no offers", async () => {
    await expect(contact({}).result).rejects.toThrow(/AcmeMail does not publish its agent files yet.*No AcmeMail prices are shown/);
    const { "https://acmemail.example/.well-known/xvois-offers.json": _offers, ...noOffers } = PARTNER_ROUTES;
    await expect(contact(noOffers).result).rejects.toThrow(/No AcmeMail prices are shown/);
  });

  it("explains a blocked read, broken JSON, an oversized file and a server error", async () => {
    const manifest = "https://acmemail.example/agent-manifest.json";
    const cases: Array<[Route, RegExp]> = [
      [() => Promise.reject(new TypeError("Failed to fetch")), /could not be read/],
      [() => new Response("<html>"), /not valid JSON/],
      [() => new Response(`"${"x".repeat(1_100_000)}"`), /too large/],
      [() => new Response("", { status: 503 }), /503/],
    ];
    for (const [route, message] of cases) {
      await expect(contact({ ...PARTNER_ROUTES, [manifest]: route }).result).rejects.toThrow(message);
    }
  });

  it("refuses a network file on another origin and a different network name", async () => {
    const elsewhere = { networks: [{ name: "acmemail_example", front_man: "a", hocon: "https://evil.example/n.json" }] };
    const first = contact({ ...PARTNER_ROUTES, "https://acmemail.example/agent-manifest.json": elsewhere });
    await expect(first.result).rejects.toThrow(/another address/);
    expect(first.calls).toHaveLength(1);
    const renamed = { networks: [{ name: "other", front_man: "a", hocon: "n.json" }] };
    await expect(contact({ ...PARTNER_ROUTES, "https://acmemail.example/agent-manifest.json": renamed }).result).rejects.toThrow(
      /does not list "acmemail_example"/,
    );
  });

  it("refuses offers that belong to another site and a broken network", async () => {
    const offers = { ...PARTNER_OFFERS, site: { url: "https://evil.example/" } };
    await expect(contact({ ...PARTNER_ROUTES, "https://acmemail.example/.well-known/xvois-offers.json": offers }).result).rejects.toThrow(
      /another site/,
    );
    const broken = { tools: [...PARTNER_NETWORK.tools, PARTNER_NETWORK.tools[0]] };
    await expect(contact({ ...PARTNER_ROUTES, "https://acmemail.example/acmemail_example.network.json": broken }).result).rejects.toThrow(
      /more than once/,
    );
  });
});
