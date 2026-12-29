import { describe, expect, it } from "vitest";
import type { SiteDetails } from "../src/contract.js";
import { DAY, everything, page, person, product, SHOP, world } from "./world.js";

const URL = `https://${SHOP}/`;
const shop = (price: string, text: string) => page("Harbor Shop", `${product("Sea lamp", price)}<h1>Harbor Shop</h1><p>${text}</p>`);
const prices = (site: SiteDetails) => ({ ...everything(site), pages: [], part: "prices" as const });
const pages = (site: SiteDetails) => ({ ...everything(site), offers: [], part: "pages" as const });

async function live() {
  const w = world();
  w.web.set(URL, shop("80.00", "We repair lamps on Monday."));
  await w.goLive("ana", [
    { kind: "fact", text: "Open on Sundays." },
    { kind: "price", title: "Repair", amount: 2_500, currency: "USD", period: "once" },
  ]);
  return w;
}
const said = async (w: Awaited<ReturnType<typeof live>>) => {
  const { offers = [], pages: texts = [], facts = [] } = (await w.sites.live.find(SHOP))?.approved() ?? {};
  return { offers: offers.map(({ title }) => title).sort(), pages: texts.length, facts };
};

describe("approving one part", () => {
  it("of the prices leaves pages and facts alone, and the other way round", async () => {
    const w = await live();
    const all = { offers: ["Repair", "Sea lamp"], pages: 1, facts: ["Open on Sundays."] };
    expect(await said(w)).toEqual(all);
    const site = await w.service.get(person(), SHOP);
    await w.service.approve(person(), SHOP, prices(site));
    w.clock.now += 5_000;
    expect(await said(w)).toEqual({ ...all, offers: ["Sea lamp"] });
    await w.service.approve(person(), SHOP, { ...pages(site), pages: [], statements: [{ kind: "fact", text: "Closed in May." }] });
    w.clock.now += 5_000;
    expect(await said(w)).toEqual({ offers: ["Sea lamp"], pages: 0, facts: ["Closed in May."] });
  });

  it("never approves a changed page together with the prices", async () => {
    const w = await live();
    w.web.set(URL, shop("90.00", "We repair nothing any more."));
    const site = await w.service.refresh(person(), SHOP);
    expect(site).toMatchObject({ toCheck: { prices: 1, pages: 1 }, noticeAction: "prices" });
    const after = await w.service.approve(person(), SHOP, prices(site));
    expect(after).toMatchObject({ toCheck: { prices: 0, pages: 1 }, noticeAction: "pages" });
    expect(after.pages[0]?.approved).toBe(false);
    expect(after.offers[0]?.approved).toBe(true);
    const done = await w.service.approve(person(), SHOP, { ...pages(after), statements: [{ kind: "fact", text: "Open on Sundays." }] });
    expect(done.toCheck).toEqual({ prices: 0, pages: 0 });
    expect(done.notice).toBeUndefined();
  });

  it("does not make the other part hold longer", async () => {
    const w = await live();
    const first = (await w.service.get(person(), SHOP)).approvedUntil ?? "";
    w.clock.now += 100 * DAY;
    await w.service.verify(person(), SHOP, "dns-txt");
    const site = await w.service.refresh(person(), SHOP);
    const after = await w.service.approve(person(), SHOP, prices(site));
    expect(after.approvedUntil).toBe(first);
    w.clock.now = Date.parse(first) - 10 * DAY;
    await w.service.verify(person(), SHOP, "dns-txt");
    const near = await w.service.refresh(person(), SHOP).catch(() => w.service.get(person(), SHOP));
    expect(near).toMatchObject({ noticeAction: "pages" });
    expect(near.notice).toContain("approvals of your pages and facts hold until");
    const renewed = await w.service.approve(person(), SHOP, { ...pages(near), statements: [{ kind: "fact", text: "Open on Sundays." }] });
    expect(Date.parse(renewed.approvedUntil ?? "")).toBeGreaterThan(Date.parse(first));
  });

  it("refuses content of the other part", async () => {
    const w = await live();
    const site = await w.service.get(person(), SHOP);
    for (const part of ["prices", "pages"] as const) {
      await expect(w.service.approve(person(), SHOP, { ...everything(site), part })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    }
  });
});
