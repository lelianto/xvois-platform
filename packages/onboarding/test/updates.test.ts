import { describe, expect, it } from "vitest";
import { agent, DAY, page, person, SHOP, world } from "./world.js";

const HOME = `https://${SHOP}/`;
const LAMP = "How much is the sea lamp?";

describe("updates of the website data", () => {
  it("are automatic until the owner turns them off, and the choice stays", async () => {
    const w = world();
    expect(await w.setUp()).toMatchObject({ automaticUpdates: true });
    await w.goLive();
    expect(await w.service.setAutomaticUpdates(person(), SHOP, false)).toMatchObject({ automaticUpdates: false, state: "live" });
    // A reading by hand, a pause and an approval do not turn them on again.
    await w.service.refresh(person(), SHOP);
    await w.service.pause(person(), SHOP);
    expect(await w.service.get(person(), SHOP)).toMatchObject({ automaticUpdates: false });
    expect(await w.service.setAutomaticUpdates(person(), SHOP, true)).toMatchObject({ automaticUpdates: true });
  });

  it("do not happen while they are off, but the proof is still checked", async () => {
    const w = world();
    const { readAt } = await w.goLive();
    await w.service.setAutomaticUpdates(person(), SHOP, false);
    const pagesRead = w.requests.length;
    w.dns.clear();
    w.clock.now += DAY;
    expect(await w.sites.daily()).toMatchObject({ checked: 1, read: 0, unread: 0, failed: 0 });
    expect(w.requests).toHaveLength(pagesRead);
    expect((await w.service.get(person(), SHOP)).readAt).toBe(readAt);
    expect(w.mails.map(({ subject }) => subject)).toEqual([`The proof of ${SHOP} is gone`]);
  });

  it("start again with the next daily job after they are turned on", async () => {
    const w = world();
    await w.goLive();
    await w.service.setAutomaticUpdates(person(), SHOP, false);
    w.clock.now += 3 * DAY;
    await w.sites.daily();
    await w.service.setAutomaticUpdates(person(), SHOP, true);
    w.clock.now += DAY;
    expect(await w.sites.daily()).toMatchObject({ checked: 1, read: 1 });
  });

  it("warn the owner once by mail before the agent stops using old data, and one update by hand is enough", async () => {
    const w = world();
    await w.goLive();
    await w.service.setAutomaticUpdates(person(), SHOP, false);
    w.clock.now += 4 * DAY;
    expect(await w.service.get(person(), SHOP)).not.toHaveProperty("notice");
    for (let index = 0; index < 2; index += 1) {
      w.clock.now += DAY;
      await w.sites.daily();
    }
    expect(w.mails.map(({ subject }) => subject)).toEqual([`Update the data of ${SHOP}`]);
    expect((await w.service.get(person(), SHOP)).notice).toContain("before 2026-12-31");
    expect(await w.visit(LAMP)).toBeDefined();
    w.clock.now += DAY;
    expect(await w.visit(LAMP)).toBeUndefined();
    expect((await w.service.get(person(), SHOP)).notice).toContain("does not use its prices and pages any more");
    // Nothing changed on the website, so the approvals hold and the agent is back.
    expect(await w.service.refresh(person(), SHOP)).toMatchObject({ state: "live", automaticUpdates: false });
    expect(await w.service.get(person(), SHOP)).not.toHaveProperty("notice");
    expect((await w.visit(LAMP))?.text).toContain("80.00");
  });

  it("by hand never put changed content live without the owner", async () => {
    const w = world();
    await w.goLive();
    await w.service.setAutomaticUpdates(person(), SHOP, false);
    w.web.set(HOME, page("Harbor Shop", '<h1>Harbor Shop</h1><p>Sea lamp for 95.00 dollars.</p><a href="/returns">Returns</a>'));
    expect((await w.service.refresh(person(), SHOP)).notice).toContain("changed on the website");
    expect((await w.visit(LAMP))?.text ?? "").not.toMatch(/80\.00|95\.00/);
  });

  it("are the choice of the owner only, and are in the log", async () => {
    const w = world();
    await w.goLive();
    const refused = { code: "FORBIDDEN" };
    await expect(w.service.setAutomaticUpdates(agent(), SHOP, false)).rejects.toMatchObject(refused);
    await expect(w.service.setAutomaticUpdates(person("bob"), SHOP, false)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await w.service.setAutomaticUpdates(person(), SHOP, false);
    await w.service.setAutomaticUpdates(person(), SHOP, true);
    const log = (await w.audit.list("ana")).filter(({ action }) => action === "sites.updates");
    expect(log.map(({ result, target }) => [result, target])).toEqual([
      ["ok", SHOP],
      ["ok", SHOP],
    ]);
  });

  it("keep the choice when it is made while the website is read", async () => {
    const w = world();
    await w.goLive();
    w.hooks.onRequest = async () => {
      w.hooks.onRequest = undefined;
      await w.service.setAutomaticUpdates(person(), SHOP, false);
    };
    expect(await w.service.refresh(person(), SHOP)).toMatchObject({ automaticUpdates: false });
  });
});
