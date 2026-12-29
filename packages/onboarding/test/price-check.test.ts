import { offerFingerprint } from "@xvois/trust";
import { describe, expect, it } from "vitest";
import type { OwnerStatement } from "../src/contract.js";
import type { WebsiteReader } from "../src/website-reader.js";
import { HOUR, page, person, product, SHOP, world } from "./world.js";

const HOME = "https://shop.example/";
const home = (price: string) =>
  page("Harbor Shop", `${product("Sea lamp", price)}<h1>Harbor Shop</h1><p>Sea lamp for ${price} dollars.</p>`);

async function shop(statements: OwnerStatement[] = [], change: Parameters<typeof world>[0] = {}) {
  const w = world(change);
  await w.goLive("ana", statements);
  const priceOf = async (title: string) => {
    const site = await w.sites.live.find(SHOP);
    const offer = site?.approved().offers.find((item) => item.title === title);
    if (!site || !offer) throw new Error(`No price of ${title}.`);
    return { siteId: site.id, offerId: offer.id, fingerprint: offerFingerprint(offer) };
  };
  const reads = () => w.requests.filter((url) => url === HOME).length;
  return { ...w, priceOf, reads };
}

describe("a price that is about to be signed", () => {
  it("is looked up on the website, once for buyers within 5 minutes", async () => {
    const w = await shop();
    const price = await w.priceOf("Sea lamp");
    const before = w.reads();
    await Promise.all([w.sites.confirmPrice(price), w.sites.confirmPrice(price)]);
    await w.sites.confirmPrice(price);
    expect(w.reads()).toBe(before + 1);
    w.clock.now += 6 * 60_000;
    await w.sites.confirmPrice(price);
    expect(w.reads()).toBe(before + 2);
  });

  it("is refused when the website shows another one, and the agent stops saying it at once", async () => {
    const w = await shop();
    const price = await w.priceOf("Sea lamp");
    w.clock.now += HOUR;
    w.web.set(HOME, home("95.00"));
    await expect(w.sites.confirmPrice(price)).rejects.toMatchObject({ code: "OFFER_INVALID" });
    expect((await w.sites.live.find(SHOP))?.approved().offers ?? []).toEqual([]);
    expect((await w.service.get(person(), SHOP)).notice).toContain("changed on the website");
    // The old price does not come back by itself, also when the website shows it again.
    w.web.set(HOME, home("80.00"));
    await expect(w.sites.confirmPrice(price)).rejects.toMatchObject({ code: "OFFER_INVALID" });
  });

  it("is refused while the website does not answer, and keeps its approval", async () => {
    const w = await shop();
    const price = await w.priceOf("Sea lamp");
    w.clock.now += HOUR;
    w.down.sites.add(SHOP);
    await expect(w.sites.confirmPrice(price)).rejects.toMatchObject({ code: "OFFER_STALE" });
    w.down.sites.clear();
    await w.sites.confirmPrice(price);
  });

  it("is refused when only its own page does not answer", async () => {
    const w = world();
    const pricing = `${HOME}pricing`;
    w.web.set(HOME, page("Harbor Shop", '<h1>Harbor Shop</h1><p>Lamps by the sea.</p><a href="/pricing">Pricing</a>'));
    w.web.set(pricing, page("Pricing", `<h1>Pricing</h1>${product("Sea lamp", "80.00")}<p>Sea lamp for 80.00 dollars.</p>`));
    await w.goLive();
    const site = await w.sites.live.find(SHOP);
    const [offer] = site?.approved().offers ?? [];
    if (!site || !offer) throw new Error("The price was not read.");
    expect(offer.source.url).toBe(pricing);
    const price = { siteId: site.id, offerId: offer.id, fingerprint: offerFingerprint(offer) };
    await w.sites.confirmPrice(price);
    w.clock.now += HOUR;
    w.web.set(pricing, { status: 503 });
    await expect(w.sites.confirmPrice(price)).rejects.toMatchObject({ code: "OFFER_STALE" });
    expect((await w.sites.live.find(SHOP))?.approved().offers).toHaveLength(1);
  });

  it("needs no look at the website when only the owner gave it", async () => {
    const w = await shop([{ kind: "price", title: "Team plan", amount: 10_000, currency: "USD", period: "month" }]);
    const price = await w.priceOf("Team plan");
    const before = w.requests.length;
    w.down.sites.add(SHOP);
    await w.sites.confirmPrice(price);
    expect(w.requests).toHaveLength(before);
  });

  it("must still be the approved one", async () => {
    const w = await shop();
    const price = await w.priceOf("Sea lamp");
    await expect(w.sites.confirmPrice({ ...price, fingerprint: "0".repeat(64) })).rejects.toMatchObject({ code: "OFFER_INVALID" });
    await expect(w.sites.confirmPrice({ ...price, siteId: "0".repeat(64) })).rejects.toMatchObject({ code: "OFFER_INVALID" });
  });

  it("reads the whole website when the quick look does not find the price, a few times an hour at most", async () => {
    // A quick look that sees nothing, such as when the price moved to a page that it does not know.
    const priceReader: WebsiteReader = {
      read: async (siteUrl) => ({
        siteUrl,
        name: "",
        lookalike: false,
        readAt: new Date(0).toISOString(),
        pages: [],
        offers: [],
        skipped: [],
      }),
    };
    const w = await shop([], { priceReader });
    const price = await w.priceOf("Sea lamp");
    const before = w.reads();
    for (let index = 0; index < 6; index += 1) {
      await w.sites.confirmPrice(price);
      w.clock.now += 6 * 60_000;
    }
    expect(w.reads()).toBe(before + 6);
    await expect(w.sites.confirmPrice(price)).rejects.toMatchObject({ code: "OFFER_STALE" });
    expect(w.reads()).toBe(before + 6);
  });
});
