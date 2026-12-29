import { XvoisError } from "@xvois/shared";
import { describe, expect, it } from "vitest";
import { readBuyLink } from "../src/buy-links.js";
import type { OwnerStatement } from "../src/contract.js";
import { everything, HOUR, page, person, product, SHOP, world } from "./world.js";

const HOME = `https://${SHOP}/`;
const PAY = "https://pay.example/lamp?plan=1";
const refusal = (code: string) => expect.objectContaining({ code });
const link = (to: string, offerId?: string): OwnerStatement => ({ kind: "link", to, ...(offerId ? { offerId } : {}) });

describe("an address to buy", () => {
  it.each([
    ["https://lumewatch.example/pricing", "https://lumewatch.example/pricing"],
    ["  HTTPS://Pay.Example/Lamp?plan=1#now ", "https://pay.example/Lamp?plan=1#now"],
    ["https://pay.example:443/", "https://pay.example/"],
    ["https://tokö.example/", "https://xn--tok-una.example/"],
    ["+62 812-3456-7890", "https://wa.me/6281234567890"],
    ["+1 (415) 555.0123", "https://wa.me/14155550123"],
    ["Sales@Shop.example", "mailto:Sales@shop.example"],
    ["mailto:sales@shop.example", "mailto:sales@shop.example"],
  ])("reads %s", (typed, expected) => {
    expect(readBuyLink(typed)).toBe(expected);
    // The form sends back what was saved.
    expect(readBuyLink(expected)).toBe(expected);
  });

  it.each([
    "http://pay.example/",
    "javascript:alert(1)",
    "java\nscript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "//pay.example/",
    "pay.example/lamp",
    "https://shop.example@evil.example/",
    "https://user:secret@pay.example/",
    "https://pay.example:8443/",
    "https://pay.example\\@evil.example/",
    "https://pay.example/a b",
    "https://localhost/",
    "https://shop.localhost/",
    "https://printer.local/",
    "https://db.internal/",
    "https://127.0.0.1/",
    "https://0x7f.1/",
    "https://2130706433/",
    "https://[::1]/",
    "https://intranet/",
    "0812 3456 7890",
    "+0812 3456 7890",
    "+62 812",
    "+62 812 3456 7890 1234 5678",
    "sales@shop",
    "sales@shop.example?bcc=other@evil.example",
    "mailto:sales@shop.example?body=hello",
    "mailto:a@shop.example,b@evil.example",
    "a%0Abcc@shop.example",
    "tel:+6281234567890",
    "",
  ])("refuses %j", (typed) => {
    expect(() => readBuyLink(typed)).toThrow(XvoisError);
  });
});

describe("where a buyer goes on", () => {
  it("is live after the owner approved it, for all prices or for one", async () => {
    const w = world();
    await w.setUp();
    const site = await w.prove();
    const offerId = site.offers[0]?.id ?? "";
    const saved = await w.service.approve(person(), SHOP, everything(site, [link("+62 812-3456-7890"), link(PAY, offerId)]));
    // The owner sees the address as buyers get it.
    expect(saved.statements).toEqual([link("https://wa.me/6281234567890"), link(PAY, offerId)]);
    await w.service.publish(person(), SHOP);
    const live = (await w.sites.live.find(SHOP))?.approved();
    expect(live?.buyLinks).toEqual({ general: "https://wa.me/6281234567890", offers: { [offerId]: PAY } });
  });

  it("leaves the price and its approval as they are", async () => {
    const plain = world();
    const linked = world();
    await plain.goLive();
    await linked.goLive("ana", [link(PAY)]);
    const [a, b] = await Promise.all([plain, linked].map(async (w) => await w.sites.live.find(SHOP)));
    expect(b?.approved().offers).toEqual(a?.approved().offers);
    expect(b?.approvals.offers[0]?.approval.capabilityFingerprint).toBe(a?.approvals.offers[0]?.approval.capabilityFingerprint);
    expect(a?.approved().buyLinks).toBeUndefined();
  });

  it("tells the owner what is wrong with an address", async () => {
    const w = world();
    await w.setUp();
    const site = await w.prove();
    await expect(w.service.approve(person(), SHOP, everything(site, [link("http://pay.example/")]))).rejects.toMatchObject({
      code: "VALIDATION_FAILED",
      message: expect.stringContaining("https://"),
    });
    await expect(w.service.approve(person(), SHOP, everything(site, [link(PAY, "no_such_price")]))).rejects.toEqual(refusal("CONFLICT"));
    await expect(w.service.approve(person(), SHOP, everything(site, [link(PAY), link("sales@shop.example")]))).rejects.toEqual(
      refusal("CONFLICT"),
    );
  });

  it("is not enough to go live, because the agent would have nothing to say", async () => {
    const w = world();
    await w.setUp();
    await w.prove();
    await w.service.approve(person(), SHOP, { pages: [], offers: [], statements: [link(PAY)] });
    await expect(w.service.publish(person(), SHOP)).rejects.toEqual(refusal("CONFLICT"));
  });

  it("goes away with its price, while the general address stays", async () => {
    const w = world();
    await w.setUp();
    const site = await w.prove();
    const offerId = site.offers[0]?.id ?? "";
    await w.service.approve(person(), SHOP, everything(site, [link("sales@shop.example"), link(PAY, offerId)]));
    await w.service.publish(person(), SHOP);
    w.web.set(HOME, page("Harbor Shop", `${product("Sea lamp", "90.00")}<h1>Harbor Shop</h1><a href="/returns">Returns</a>`));
    w.clock.now += HOUR;
    await w.service.refresh(person(), SHOP);
    const live = (await w.sites.live.find(SHOP))?.approved();
    expect(live?.offers).toEqual([]);
    expect(live?.buyLinks).toEqual({ general: "mailto:sales@shop.example", offers: {} });
  });

  it("stops at once when the proof of the domain is gone", async () => {
    const w = world();
    await w.goLive("ana", [link(PAY)]);
    expect((await w.sites.live.find(SHOP))?.approved().buyLinks).toBeDefined();
    w.dns.clear();
    w.clock.now += 25 * HOUR;
    await w.sites.daily();
    const live = await w.sites.live.find(SHOP);
    expect(live).toMatchObject({ mayQuote: false });
    expect(live?.approved().offers).toHaveLength(1);
    expect(live?.approved().buyLinks).toBeUndefined();
  });

  it("does not count when the saved address is not the approved one", async () => {
    const w = world();
    await w.goLive("ana", [link(PAY)]);
    const { SITES, siteKey } = await import("../src/site-record.js");
    const id = siteKey("ana", SHOP);
    const record = await w.store.get<{ approvals: { statements: OwnerStatement[] } }>(SITES, id);
    if (!record) throw new Error("no record");
    record.approvals.statements = [link("https://evil.example/")];
    await w.store.transaction(async (tx) => tx.set(SITES, id, record));
    expect((await w.sites.live.find(SHOP))?.approved().buyLinks).toBeUndefined();
  });
});
