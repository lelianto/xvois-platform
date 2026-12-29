import type { XvoisError } from "@xvois/shared";
import { MemoryStore, SqliteStore, type Store } from "@xvois/store";
import { describe, expect, it } from "vitest";
import { createEmailCodes, type Mail } from "../src/index.js";

const MINUTE = 60_000;
const secret = "test-secret-for-codes-0123456789-abcdef";
const email = "ana@shop.example";

function setup(store: Store = new MemoryStore()) {
  const clock = { at: Date.parse("2026-12-24T08:00:00.000Z") };
  const mails: Mail[] = [];
  const mailer = { send: async (mail: Mail) => void mails.push(mail) };
  const codes = createEmailCodes({ store, secret, mailer, now: () => clock.at });
  const lastCode = () => /\b\d{6}\b/.exec(mails.at(-1)?.text ?? "")?.[0] ?? "";
  const start = (to = email, client = "client") => codes.start({ email: to, client });
  return { store, clock, mails, codes, lastCode, start };
}
const wrongFor = (code: string, n = 1) => String((Number(code) + n) % 1_000_000).padStart(6, "0");
const problem = (promise: Promise<unknown>) =>
  promise.then(
    () => "OK",
    (error: XvoisError) => error.details.problem ?? error.code,
  );

describe("email codes", () => {
  it("mails six digits, stores no code and no address, and accepts the code once", async () => {
    const { store, mails, codes, lastCode, start } = setup();
    const token = await start(" Ana@Shop.example ");
    expect(mails).toHaveLength(1);
    expect(mails[0]?.to).toBe(email);
    expect(mails[0]?.subject).not.toContain(lastCode());
    const stored = JSON.stringify([await store.list("email_codes"), await store.list("signin_limits")]);
    for (const secretValue of [lastCode(), token, "shop.example"]) expect(stored).not.toContain(secretValue);

    expect(await codes.verify({ email, code: lastCode(), token })).toBe(email);
    expect(await problem(codes.verify({ email, code: lastCode(), token }))).toBe("CODE_EXPIRED");
  });

  it("allows only one of many requests with the right code at the same time", async () => {
    const { codes, lastCode, start } = setup();
    const token = await start();
    const code = lastCode();
    const results = await Promise.all(Array.from({ length: 20 }, () => problem(codes.verify({ email, code, token }))));
    expect(results.filter((result) => result === "OK")).toHaveLength(1);
  });

  it.each([
    ["memory", () => new MemoryStore()],
    ["sqlite", () => new SqliteStore(":memory:")],
  ])("counts 200 guesses at the same time as five tries (%s)", async (_name, open) => {
    const { store, codes, lastCode, start } = setup(open());
    const token = await start();
    const code = lastCode();
    const results = await Promise.all(
      Array.from({ length: 200 }, (_, i) => problem(codes.verify({ email, code: wrongFor(code, i + 1), token }))),
    );
    expect(results.filter((result) => result === "CODE_WRONG")).toHaveLength(4);
    expect(results.filter((result) => result === "TOO_MANY_TRIES")).toHaveLength(196);
    expect(await problem(codes.verify({ email, code, token }))).toBe("TOO_MANY_TRIES");
    await store.close();
  });

  it("ends after 10 minutes", async () => {
    const { clock, codes, lastCode, start } = setup();
    const token = await start();
    clock.at += 10 * MINUTE;
    expect(await problem(codes.verify({ email, code: lastCode(), token }))).toBe("CODE_EXPIRED");
  });

  it("works only in the browser that asked, and only for the address that asked", async () => {
    const { codes, lastCode, start } = setup();
    const attacker = await start("eve@shop.example");
    await start();
    const code = lastCode();
    expect(await problem(codes.verify({ email, code, token: undefined }))).toBe("CODE_EXPIRED");
    expect(await problem(codes.verify({ email, code, token: "A".repeat(43) }))).toBe("CODE_EXPIRED");
    expect(await problem(codes.verify({ email, code, token: attacker }))).toBe("CODE_WRONG");
  });

  it("does not let the owner of one address sign in with another one", async () => {
    const { codes, lastCode, start } = setup();
    const token = await start("eve@shop.example");
    expect(await problem(codes.verify({ email, code: lastCode(), token }))).toBe("CODE_WRONG");
  });

  it("voids the code before when the same browser asks again", async () => {
    const { codes, lastCode, start } = setup();
    const previous = await start();
    const code = lastCode();
    const token = await codes.start({ email, client: "client", previous });
    expect(await problem(codes.verify({ email, code, token: previous }))).toBe("CODE_EXPIRED");
    expect(await problem(codes.verify({ email, code: lastCode(), token }))).toBe("OK");
  });

  it("limits the codes for one address, also from many clients at once, and mails nothing more", async () => {
    const { clock, mails, start } = setup();
    const results = await Promise.all(Array.from({ length: 30 }, (_, i) => problem(start(email, `client-${i}`))));
    expect(results.filter((result) => result === "OK")).toHaveLength(5);
    expect(results.filter((result) => result === "RATE_LIMITED")).toHaveLength(25);
    expect(mails).toHaveLength(5);
    expect(await problem(start("budi@shop.example"))).toBe("OK");
    for (let hour = 0; hour < 8; hour += 1) {
      clock.at += 60 * MINUTE;
      await Promise.all(Array.from({ length: 6 }, () => problem(start())));
    }
    expect(mails.filter((mail) => mail.to === email)).toHaveLength(15);
  });

  it("limits the codes that one client asks for", async () => {
    const { mails, start } = setup();
    for (let i = 0; i < 40; i += 1) await problem(start(`person${i}@shop.example`));
    expect(mails).toHaveLength(30);
    expect(await problem(start("late@shop.example", "other"))).toBe("OK");
  });

  it("does not let strangers use up the codes of a person who is signed in", async () => {
    const { codes, start } = setup();
    for (let i = 0; i < 6; i += 1) await problem(start(email, `stranger-${i}`));
    expect(await problem(start())).toBe("RATE_LIMITED");
    expect(await problem(codes.start({ email, client: "client", accountId: "ana" }))).toBe("OK");
  });

  it("tells about the first refusal only, so that the log stays small", async () => {
    const { start } = setup();
    for (let i = 0; i < 5; i += 1) await start();
    const first = await start().catch((error: XvoisError) => error.details.first);
    const second = await start().catch((error: XvoisError) => error.details.first);
    expect([first, second]).toEqual([true, false]);
  });

  it("needs a long secret", () => {
    const make = (value: string) => () => createEmailCodes({ store: new MemoryStore(), secret: value, mailer: { send: async () => {} } });
    expect(make("")).toThrow(/XVOIS_AUTH_SECRET/);
    expect(make("short")).toThrow(/XVOIS_AUTH_SECRET/);
  });
});
