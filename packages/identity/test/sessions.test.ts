import { MemoryStore } from "@xvois/store";
import { describe, expect, it } from "vitest";
import { createAccounts, createSessions, isLoopbackUrl, localPath, refuseDevelopmentAid } from "../src/index.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const start = Date.parse("2026-12-24T08:00:00.000Z");
const WINDOWS_CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

async function setup(publicUrl = "https://xvois.com") {
  const store = new MemoryStore();
  const clock = { at: start };
  const now = () => clock.at;
  const accounts = createAccounts({ store, now });
  const sessions = createSessions({ store, accounts, publicUrl, now });
  const { account } = await accounts.signInWithEmail("ana@shop.example");
  const signIn = async (accountId = account.id) => {
    const { cookie, current } = await sessions.create(accountId, { device: "Test" });
    return { cookie, current, request: withCookie(cookie) };
  };
  return { store, clock, accounts, sessions, account, signIn };
}
const withCookie = (cookie: string) => ({ headers: new Headers({ cookie: cookie.split(";")[0] ?? "" }) });
const none = { headers: new Headers() };

describe("sessions", () => {
  it("keeps the value only as a hash and sends it in a cookie that pages and other hosts cannot touch", async () => {
    const { store, sessions, account, signIn } = await setup();
    const { cookie, request } = await signIn();
    expect(cookie).toMatch(/^__Host-xvois_session=[A-Za-z0-9_-]{43}; Max-Age=5184000; Path=\/; HttpOnly; SameSite=Lax; Secure$/);
    const value = cookie.slice(cookie.indexOf("=") + 1, cookie.indexOf(";"));
    expect(JSON.stringify(await store.list("sessions"))).not.toContain(value);
    const current = await sessions.read(request);
    expect(current).toMatchObject({ account, actor: { kind: "human", accountId: account.id, authenticatedAt: start } });
    expect(JSON.stringify(current)).not.toContain(value);
  });

  it("uses a plain cookie name only for http on this computer", async () => {
    const local = await (await setup("http://localhost:3000")).signIn();
    expect(local.cookie).toMatch(/^xvois_session=[^;]+; Max-Age=5184000; Path=\/; HttpOnly; SameSite=Lax$/);
    for (const url of ["http://xvois.com", "https://localhost:3000"]) {
      expect((await (await setup(url)).signIn()).cookie).toMatch(/^__Host-.*; Secure$/);
    }
  });

  it("reads nothing but its own cookie", async () => {
    const { sessions, signIn } = await setup();
    const { cookie } = await signIn();
    const value = cookie.slice(cookie.indexOf("=") + 1, cookie.indexOf(";"));
    for (const headers of [
      {},
      { authorization: `Bearer ${value}` },
      { cookie: `xvois_session=${value}` },
      { cookie: "__Host-xvois_session=" },
      { cookie: `__Host-xvois_session=${"A".repeat(43)}` },
    ]) {
      expect(await sessions.read({ headers: new Headers(headers as Record<string, string>) })).toBeUndefined();
    }
  });

  it("ends after 14 days without use, and after 60 days in any case", async () => {
    const { clock, sessions, signIn } = await setup();
    const idle = await signIn();
    clock.at += 14 * DAY;
    expect(await sessions.read(idle.request)).toBeUndefined();

    const busy = await signIn();
    const born = clock.at;
    for (let day = 13; day < 60; day += 13) {
      clock.at = born + day * DAY;
      expect(await sessions.read(busy.request)).toBeDefined();
    }
    clock.at = born + 60 * DAY;
    expect(await sessions.read(busy.request)).toBeUndefined();
  });

  it("writes the last use at most once an hour, and never brings an ended session back", async () => {
    const { store, clock, sessions, signIn } = await setup();
    const { request } = await signIn();
    let writes = 0;
    const run = store.transaction.bind(store);
    store.transaction = (work) => {
      writes += 1;
      return run(work);
    };
    for (let i = 0; i < 20; i += 1) await sessions.read(request);
    expect(writes).toBe(0);
    clock.at += HOUR;
    await sessions.read(request);
    await sessions.read(request);
    expect(writes).toBe(1);
    clock.at += HOUR;
    await Promise.all([sessions.end(request), sessions.read(request), sessions.read(request)]);
    expect(await store.list("sessions")).toEqual([]);
  });

  it("does not count use as a new proof", async () => {
    const { clock, sessions, signIn } = await setup();
    const { request } = await signIn();
    clock.at += 2 * HOUR;
    await sessions.read(request);
    expect((await sessions.read(request))?.actor.authenticatedAt).toBe(start);
  });

  it("gives a confirmed session a new value, so a copied old cookie gains nothing", async () => {
    const { clock, sessions, signIn } = await setup();
    const { request, current } = await signIn();
    clock.at += HOUR;
    const refreshed = await sessions.refresh(request);
    expect(refreshed?.current.actor).toMatchObject({ sessionId: current.actor.sessionId, authenticatedAt: clock.at });
    expect(await sessions.read(request)).toBeUndefined();
    expect(await sessions.read(withCookie(refreshed?.cookie ?? ""))).toEqual(refreshed?.current);
    expect(await sessions.refresh(request)).toBeUndefined();
    clock.at = start + 60 * DAY;
    expect(await sessions.read(withCookie(refreshed?.cookie ?? ""))).toBeUndefined();
  });

  it("lists the devices of one person, and ends one or all others", async () => {
    const { clock, accounts, sessions, account, signIn } = await setup();
    const budi = await accounts.signInWithEmail("budi@shop.example");
    const other = await signIn(budi.account.id);
    const first = await signIn();
    clock.at += 1_000;
    const second = await signIn();
    clock.at += 1_000;
    const third = await signIn();
    const listed = await sessions.list(first.current.actor);
    expect(listed.map(({ id, current }) => [id, current])).toEqual([
      [third.current.actor.sessionId, false],
      [second.current.actor.sessionId, false],
      [first.current.actor.sessionId, true],
    ]);
    expect(listed[0]).toMatchObject({ device: "Test", createdAt: "2026-12-24T08:00:02.000Z" });

    expect(await sessions.endById(account.id, other.current.actor.sessionId)).toBe(false);
    expect(await sessions.endById(account.id, second.current.actor.sessionId)).toBe(true);
    expect(await sessions.read(second.request)).toBeUndefined();
    expect(await sessions.endAll(account.id, first.current.actor.sessionId)).toBe(1);
    expect(await sessions.read(third.request)).toBeUndefined();
    expect(await sessions.read(first.request)).toBeDefined();
    expect(await sessions.read(other.request)).toBeDefined();
  });

  it("ends every session of a person who has more than one page of them", async () => {
    const { store, sessions, account, signIn } = await setup();
    await store.transaction(async (tx) => {
      for (let i = 0; i < 620; i += 1) tx.set("sessions", `s${i}`, { accountId: account.id, id: String(i) });
    });
    await signIn();
    expect(await sessions.endAll(account.id)).toBe(621);
    expect(await store.list("sessions")).toEqual([]);
  });

  it("is over when the account is gone", async () => {
    const { accounts, sessions, account, signIn } = await setup();
    const { request } = await signIn();
    await accounts.remove(account.id);
    expect(await sessions.read(request)).toBeUndefined();
    expect(await sessions.read(none)).toBeUndefined();
  });

  it("names a device without keeping the whole user agent", async () => {
    const { sessions, account } = await setup();
    const { current } = await sessions.create(account.id, { userAgent: WINDOWS_CHROME });
    expect((await sessions.list(current.actor))[0]?.device).toBe("Chrome on Windows");
    const odd = await sessions.create(account.id, { userAgent: "<script>" });
    expect((await sessions.list(odd.current.actor)).map(({ device }) => device)).toContain("Unknown device");
  });
});

describe("addresses", () => {
  it.each(["/account", "/sites/shop.example?tab=1#top", "/"])("keeps the local path %s", (path) => {
    expect(localPath(path, "https://xvois.com")).toBe(path);
  });

  it.each([
    "https://evil.example",
    "//evil.example",
    "/\\evil.example",
    "/.//evil.example",
    "/a/..//evil.example",
    "/\t/evil.example",
    "/%0d\nSet-Cookie: a=b",
    "javascript:alert(1)",
    "account",
    "",
    "/api/auth/google/start",
    "/x/../api/auth/google/start",
    `/${"a".repeat(4_000)}`,
    undefined,
  ])("refuses %j as the page to return to", (path) => {
    expect(localPath(path, "https://xvois.com")).toBeUndefined();
  });

  it("allows test stand-ins on this computer only", () => {
    expect(isLoopbackUrl("http://localhost.evil.example")).toBe(false);
    expect(() => refuseDevelopmentAid("X", {}, "http://127.0.0.1:3000")).not.toThrow();
    expect(() => refuseDevelopmentAid("X", { K_SERVICE: "web" }, "http://127.0.0.1:3000")).toThrow(/X is for tests/);
    expect(() => refuseDevelopmentAid("X", {}, "https://xvois.com")).toThrow(/X is for tests/);
  });
});
