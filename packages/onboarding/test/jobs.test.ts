import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { testAidFromEnv } from "../src/test-aid.js";
import { DAY, everything, HOUR, page, person, SHOP, world } from "./world.js";

const HOME = `https://${SHOP}/`;
const RETURNS = `${HOME}returns`;

describe("the daily job", () => {
  it("does nothing for a site that was just checked, and is safe to repeat", async () => {
    const w = world();
    await w.goLive();
    expect(await w.sites.daily()).toMatchObject({ checked: 0, failed: 0, more: false });
    w.clock.now += DAY;
    expect(await w.sites.daily()).toMatchObject({ checked: 1, read: 1, changed: 0, unread: 0, mailed: 0, failed: 0 });
    expect(await w.sites.daily()).toMatchObject({ checked: 0, read: 0 });
    expect(await w.store.list("site_queue")).toHaveLength(1);
  });

  it("two jobs at once check each site once and send one mail", async () => {
    const w = world();
    await w.goLive();
    w.web.set(RETURNS, page("Returns", "<p>Something else.</p>"));
    w.clock.now += DAY;
    const results = await Promise.all([w.sites.daily(), w.make().daily()]);
    expect(results.reduce((sum, { checked }) => sum + checked, 0)).toBe(1);
    expect(results).toContainEqual(expect.objectContaining({ checked: 1, read: 1, changed: 1, unread: 0 }));
    expect(w.mails).toHaveLength(1);
    expect(w.mails[0]).toMatchObject({ to: "ana@mail.example", subject: expect.stringContaining("changed") });
    expect(w.mails[0]?.text).toContain(`https://xvois.com/sites/${SHOP}`);
    for (let index = 0; index < 3; index += 1) {
      w.clock.now += DAY;
      await w.sites.daily();
    }
    expect(w.mails).toHaveLength(1);
  });

  it("reports a site that could not be read separately from a failure of the job", async () => {
    const w = world();
    await w.goLive();
    w.down.sites.add(SHOP);
    w.clock.now += DAY;
    expect(await w.sites.daily()).toMatchObject({ checked: 1, read: 0, changed: 0, unread: 1, failed: 0 });
    expect(await w.sites.live.find(SHOP)).toBeDefined();
    w.down.sites.delete(SHOP);
    w.clock.now += DAY;
    expect(await w.sites.daily()).toMatchObject({ checked: 1, read: 1, changed: 0, unread: 0, failed: 0 });
  });

  it("mails once when the proof is gone and once when the agent stops", async () => {
    const w = world();
    await w.goLive();
    w.dns.clear();
    for (let index = 0; index < 8; index += 1) {
      w.clock.now += DAY;
      await w.sites.daily();
    }
    expect(w.mails.map(({ subject }) => subject)).toEqual([`The proof of ${SHOP} is gone`, `The agent of ${SHOP} is off`]);
  });

  it("does not punish a site when DNS itself fails", async () => {
    const w = world();
    await w.goLive();
    w.down.dns = true;
    w.clock.now += DAY;
    await w.sites.daily();
    expect(await w.sites.live.find(SHOP)).toMatchObject({ mayQuote: true });
    expect(w.mails).toEqual([]);
  });

  it("tries a refused mail again", async () => {
    const w = world();
    await w.goLive();
    w.web.set(RETURNS, page("Returns", "<p>Something else.</p>"));
    w.mail.fail = true;
    w.clock.now += DAY;
    expect(await w.sites.daily()).toMatchObject({ failed: 1, mailed: 0 });
    w.mail.fail = false;
    w.clock.now += 4 * HOUR;
    expect(await w.sites.daily()).toMatchObject({ failed: 0, mailed: 1 });
  });

  it("warns before the approvals run out", async () => {
    const w = world();
    await w.goLive();
    w.clock.now += 340 * DAY;
    await w.sites.daily();
    expect(w.mails.map(({ subject }) => subject)).toContain(`Approve the content of ${SHOP} again`);
  });

  it("goes on when one site fails, and does a limited amount in one call", async () => {
    const w = world();
    const names = ["s0.example", "s1.example", "s2.example"];
    for (const name of names) {
      w.web.set(`https://${name}/`, page("Shop", "<p>We sell tea.</p>"));
      await w.setUp("ana", `https://${name}`);
      await w.service.approve(person(), name, everything(await w.prove("ana", name)));
    }
    w.clock.now += DAY;
    const broken = w.make({ contactOf: async () => undefined, maxSites: 2 });
    // A site without any version of its content is broken.
    const [record] = await w.store.list<{ contentId: string }>("sites", { limit: 1 });
    await w.store.transaction(async (tx) => tx.delete("site_contents", record?.data.contentId ?? ""));
    const first = await broken.daily();
    expect(first).toMatchObject({ checked: 2, more: true });
    const second = await broken.daily();
    expect(first.checked + second.checked).toBe(3);
    expect(first.failed + second.failed).toBe(1);
    expect(first.read + second.read).toBe(2);
  });

  it("does not read or mail about a site that was never proven", async () => {
    const w = world();
    await w.setUp();
    const before = w.requests.length;
    w.clock.now += 10 * DAY;
    expect(await w.sites.daily()).toMatchObject({ checked: 1, read: 0, mailed: 0 });
    expect(w.requests).toHaveLength(before);
  });

  it("removes old previews, counters and content that nothing uses", async () => {
    const w = world();
    await w.goLive();
    w.clock.now += 2 * DAY;
    await w.sites.daily();
    expect(await w.store.list("site_previews")).toEqual([]);
    expect(await w.store.list("site_preview_addresses")).toEqual([]);
    expect(await w.store.list("site_contents")).toHaveLength(1);
    expect(await w.sites.live.find(SHOP)).toBeDefined();
  });
});

describe("safety", () => {
  it("the operator stops a site, and its owner cannot put it back", async () => {
    const w = world();
    await w.goLive();
    await w.sites.decide({ domain: SHOP, action: "stop", reason: "Reported by Bob" });
    expect(await w.sites.live.find(SHOP)).toBeUndefined();
    const site = await w.service.get(person(), SHOP);
    expect(site).toMatchObject({ state: "held", notice: expect.stringContaining("stopped") });
    await expect(w.service.publish(person(), SHOP)).rejects.toMatchObject({ code: "FORBIDDEN" });
    // Also not with a new start.
    await w.service.remove(person(), SHOP);
    await w.setUp();
    await w.service.approve(person(), SHOP, everything(await w.prove()));
    await expect(w.service.publish(person(), SHOP)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(JSON.stringify(await w.audit.list("ana", { limit: 50 }))).not.toContain("Bob");
    await w.sites.decide({ domain: SHOP, action: "allow", reason: "Checked" });
    expect((await w.service.publish(person(), SHOP)).state).toBe("live");
  });

  it("holds a name that can imitate another one until a person allows it", async () => {
    const w = world({ operatorEmail: "ops@xvois.example" });
    const domain = "xn--pypal-4ve.com";
    w.web.set(`https://${domain}/`, page("Pay", "<p>We sell tea.</p>"));
    await w.setUp("ana", `https://${domain}`);
    await w.service.approve(person(), domain, everything(await w.prove("ana", domain)));
    expect(await w.service.get(person(), domain)).toMatchObject({ domain, state: "held", notice: expect.stringContaining("a person") });
    await expect(w.service.publish(person(), domain)).rejects.toMatchObject({ code: "FORBIDDEN" });
    w.clock.now += DAY;
    await w.sites.daily();
    w.clock.now += DAY;
    await w.sites.daily();
    expect(w.mails.map(({ to }) => to)).toEqual(["ops@xvois.example"]);
    await w.sites.decide({ domain, action: "allow", reason: "ok" });
    expect((await w.service.publish(person("ana", w.clock.now), domain)).state).toBe("live");
  });

  it("holds a live site when its name changes to a mixed one", async () => {
    const w = world();
    await w.goLive();
    w.web.set(HOME, page("P\u0430yPal", "<p>Pay here please.</p>"));
    w.clock.now += HOUR;
    const site = await w.service.refresh(person(), SHOP);
    // The name that people see is still the approved one.
    expect(site).toMatchObject({ name: "Harbor Shop", state: "live" });
    await w.service.approve(person("ana", w.clock.now), SHOP, everything(site));
    expect(await w.service.get(person(), SHOP)).toMatchObject({ state: "held", name: SHOP });
    expect(await w.sites.live.find(SHOP)).toBeUndefined();
  });

  it("collects reports, limits them, and mails each one once", async () => {
    const w = world({ operatorEmail: "ops@xvois.example" });
    const report = (client: string) => w.sites.report({ domain: SHOP, reason: "Not real\nBcc: x", client });
    for (let index = 0; index < 5; index += 1) await report("1.1.1.1");
    await expect(report("1.1.1.1")).rejects.toMatchObject({ code: "RATE_LIMITED" });
    await expect(w.sites.report({ domain: "no domain", reason: "x", client: "2.2.2.2" })).rejects.toMatchObject({ code: "INVALID_URL" });
    w.mail.fail = true;
    expect(await w.sites.daily()).toMatchObject({ failed: 1 });
    w.mail.fail = false;
    await w.sites.daily();
    await w.sites.daily();
    expect(w.mails).toHaveLength(1);
    expect(w.mails[0]?.text).toContain('"Not real\\nBcc: x"');
  });
});

describe("live sites", () => {
  it("shows a pause on another server within seconds", async () => {
    const w = world();
    await w.goLive();
    const other = w.make({ refreshMs: 3_000 });
    expect(await other.live.find(`www.${SHOP}`)).toBeDefined();
    await w.service.pause(person(), SHOP);
    expect(await other.live.find(SHOP)).toBeDefined();
    expect(await other.live.find(SHOP, { fresh: true })).toBeUndefined();
    w.clock.now += 3_000;
    expect(await other.live.find(SHOP)).toBeUndefined();
    expect(await other.live.list()).toEqual([]);
  });

  it("finds an agent at once after it goes live, also when somebody asked for it just before", async () => {
    const w = world();
    const other = w.make({ refreshMs: 3_000 });
    expect(await other.live.find(SHOP)).toBeUndefined();
    await w.goLive();
    expect(await other.live.find(SHOP)).toBeDefined();
  });

  it("one broken site does not hide the others", async () => {
    const w = world();
    await w.goLive();
    w.web.set("https://tea.example/", page("Tea", "<p>We sell tea.</p>"));
    await w.setUp("bob", "https://tea.example");
    await w.service.approve(person("bob"), "tea.example", everything(await w.prove("bob", "tea.example")));
    await w.service.publish(person("bob"), "tea.example");
    const [broken] = (await w.store.list<{ domain: string; contentId: string }>("sites")).filter(({ data }) => data.domain === SHOP);
    await w.store.transaction(async (tx) => tx.delete("site_contents", broken?.data.contentId ?? ""));
    const other = w.make();
    expect((await other.live.list()).map(({ domain }) => domain)).toEqual(["tea.example"]);
    expect(w.errors).toHaveLength(1);
  });
});

describe("the aid for tests", () => {
  const folders: string[] = [];
  afterEach(() => Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true }))));
  const local = { XVOIS_PUBLIC_URL: "http://localhost:3000" };

  it("is off unless it is asked for", () => {
    expect(testAidFromEnv({ K_SERVICE: "xvois", XVOIS_PUBLIC_URL: "https://xvois.com" })).toEqual({ allowLoopback: false });
    expect(testAidFromEnv({ ...local, XVOIS_ALLOW_LOOPBACK_SITES: "false" })).toEqual({ allowLoopback: false });
  });

  it.each([{ XVOIS_TEST_DNS_FILE: "dns.json" }, { XVOIS_ALLOW_LOOPBACK_SITES: "true" }])("refuses to start on a real server: %o", (aid) => {
    for (const env of [
      { ...local, K_SERVICE: "xvois" },
      { XVOIS_PUBLIC_URL: "https://xvois.com" },
      { XVOIS_PUBLIC_URL: "http://localhost.evil.example" },
      { XVOIS_PUBLIC_URL: "" },
      {},
    ]) {
      expect(() => testAidFromEnv({ ...env, ...aid }), JSON.stringify(env)).toThrow(expect.objectContaining({ code: "CONFIG_ERROR" }));
    }
    expect(() => testAidFromEnv({ ...local, ...aid })).not.toThrow();
  });

  it("answers DNS from the file, which a test can change while it runs", async () => {
    const folder = await mkdtemp(join(tmpdir(), "xvois-dns-"));
    folders.push(folder);
    const file = join(folder, "dns.json");
    const { lookupTxt } = testAidFromEnv({ ...local, XVOIS_TEST_DNS_FILE: file });
    await expect(lookupTxt?.("a")).rejects.toMatchObject({ code: "FETCH_FAILED" });
    await writeFile(file, JSON.stringify({ a: ["one", 2] }));
    expect(await lookupTxt?.("a")).toEqual({ agreed: ["one"], seen: ["one"] });
    expect(await lookupTxt?.("toString")).toEqual({ agreed: [], seen: [] });
  });
});
