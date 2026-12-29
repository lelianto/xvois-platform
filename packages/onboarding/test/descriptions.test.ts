import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SITES, siteKey, type SiteRecord } from "../src/site-record.js";
import { everything, HOUR, page, person, product, SHOP, world, type World } from "./world.js";

const HOME = `https://${SHOP}/`;
const fixture = (name: string) => readFileSync(new URL(`../../../fixtures/offers/${name}`, import.meta.url), "utf8");
const lamp = (text: string, price = "80.00") =>
  page("Harbor Shop", `${product("Sea lamp", price).replace('"description":"Sea lamp"', `"description":"${text}"`)}<h1>Harbor Shop</h1>`);

async function live(html: string): Promise<World> {
  const w = world();
  w.web.set(HOME, html);
  await w.goLive();
  return w;
}
const shown = async (w: World, id: string) => (await w.sites.live.find(SHOP))?.approved().offers.find((offer) => offer.id === id);
async function change(w: World, html: string) {
  w.web.set(HOME, html);
  w.clock.now += HOUR;
  return w.service.refresh(person(), SHOP);
}

describe("the description of a price", () => {
  // Two of our own products, then websites that are built in other ways: a hotel with structured data and a plain table.
  it.each([
    ["Lumewatch", "lumewatch-pricing.html", "offer_agency", "100 monitors", "50 monitors"],
    ["AcmeMail", "price-cards.html", "offer_grow", "50,000 emails", "5,000 emails"],
    ["AcmeMail in Indonesian", "acmemail-id.html", "offer_tumbuh", "50.000 email", "5.000 email"],
    ["a hotel", "jsonld-hotel.html", "offer_hvd_01", "Double bed", "Single bed"],
    ["a table", "pricing-table.html", "offer_kamar_standar", "Tersedia", "Habis"],
  ])("of %s stops when the website changes it, and the price goes on", async (_name, file, id, old, next) => {
    const html = fixture(file);
    const w = await live(html);
    const before = await shown(w, id);
    expect(before?.description).toContain(old);

    const site = await change(w, html.replaceAll(old, next));
    const after = await shown(w, id);
    expect(after?.price).toEqual(before?.price);
    expect(after?.description).toBe(before?.title);
    expect(JSON.stringify(after)).not.toContain(next);
    expect(site.notice).toContain("changed on the website");
    expect(site.offers.find((offer) => offer.id === id)).toMatchObject({ approved: true, descriptionWaits: true });
  });

  it("comes back only when the owner approves the new text", async () => {
    const w = await live(lamp("Shines for ten hours"));
    await change(w, lamp("Shines for five hours"));
    // The old text on the website again is not a new approval.
    const site = await change(w, lamp("Shines for ten hours"));
    expect((await shown(w, "offer_sea_lamp"))?.description).toBe("Sea lamp");
    await w.service.approve(person(), SHOP, everything(site));
    expect((await shown(w, "offer_sea_lamp"))?.description).toBe("Shines for ten hours");
    expect((await w.service.get(person(), SHOP)).offers[0]?.descriptionWaits).toBeUndefined();
  });

  it("does not stop for another line break", async () => {
    const w = await live(lamp("Shines for ten hours"));
    const site = await change(w, lamp("Shines  for ten hours "));
    expect((await shown(w, "offer_sea_lamp"))?.description).toContain("ten hours");
    expect(site.notice).toBeUndefined();
  });

  it("is shown to the owner, who cannot approve one they did not see", async () => {
    const w = world();
    w.web.set(HOME, lamp("Shines for ten hours"));
    await w.setUp();
    const site = await w.prove();
    expect(site.offers[0]?.description).toBe("Shines for ten hours");
    await change(w, lamp("Shines for five hours"));
    await expect(w.service.approve(person(), SHOP, everything(site))).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("is left out when it says no more than the title", async () => {
    const w = world();
    await w.setUp();
    expect((await w.prove()).offers[0]).not.toHaveProperty("description");
  });

  it("counts a price that changed together with its description once", async () => {
    const w = await live(lamp("Shines for ten hours"));
    const site = await change(w, lamp("Shines for five hours", "90.00"));
    expect(await shown(w, "offer_sea_lamp")).toBeUndefined();
    expect(site.notice).toMatch(/^1 approved part /);
  });

  it("of an approval from before this rule waits for the owner, and the price goes on", async () => {
    const w = await live(lamp("Shines for ten hours"));
    const id = siteKey("ana", SHOP);
    const record = await w.store.get<SiteRecord>(SITES, id);
    if (!record?.approvals) throw new Error("no approvals");
    const offers = record.approvals.offers.map(({ offerId, approval }) => ({ offerId, approval }));
    await w.store.transaction(async (tx) => tx.set(SITES, id, { ...record, approvals: { ...record.approvals, offers } } as SiteRecord));
    expect(await shown(w, "offer_sea_lamp")).toMatchObject({ description: "Sea lamp", price: { amount: { amount: 8_000 } } });
    const site = await w.service.get(person(), SHOP);
    expect(site.notice).toContain("Buyers do not see the description of 1 price");
    expect(site.offers[0]).toMatchObject({ approved: true, descriptionWaits: true });
  });
});
