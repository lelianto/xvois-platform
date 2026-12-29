import { MemoryStore } from "@xvois/store";
import { describe, expect, it } from "vitest";
import { createAccounts, removeExpiredSignInData } from "../src/index.js";

const code = (value: string) => expect.objectContaining({ code: value });

function setup() {
  const store = new MemoryStore();
  return { store, accounts: createAccounts({ store }) };
}
const google = (subject: string, email: string, authoritative = true) => ({ subject, email, authoritative });

describe("accounts", () => {
  it("makes one account for two first sign-ins at the same time", async () => {
    const { store, accounts } = setup();
    const results = await Promise.all([
      accounts.signInWithEmail("ana@gmail.com"),
      accounts.signInWithGoogle(google("g1", "ana@gmail.com")),
      accounts.signInWithEmail(" Ana@Gmail.com "),
      accounts.signInWithGoogle(google("g1", "ana@gmail.com")),
    ]);
    expect(new Set(results.map((result) => result?.account.id)).size).toBe(1);
    expect(results.filter((result) => result?.created)).toHaveLength(1);
    expect(await store.list("accounts")).toHaveLength(1);
  });

  it("finds a Google account by its subject, also after its address changed", async () => {
    const { accounts } = setup();
    const first = await accounts.signInWithGoogle(google("g1", "ana@gmail.com"));
    const later = await accounts.signInWithGoogle(google("g1", "other@shop.example", false));
    expect(later?.account).toEqual(first?.account);
    expect(later?.account.email).toBe("ana@gmail.com");
  });

  it("does not join, or make, an account for an address that Google is not the authority for", async () => {
    const { store, accounts } = setup();
    const owner = await accounts.signInWithEmail("ana@shop.example");
    expect(await accounts.signInWithGoogle(google("attacker", "ana@shop.example", false))).toBeUndefined();
    expect(await accounts.signInWithGoogle(google("attacker", "new@shop.example", false))).toBeUndefined();
    expect(await accounts.identities(owner.account.id)).toHaveLength(1);
    expect(await store.list("accounts")).toHaveLength(1);
  });

  it("links Google once the address was proved with a code", async () => {
    const { accounts } = setup();
    const owner = await accounts.signInWithEmail("ana@shop.example");
    const proved = await accounts.signInWithEmail("ana@shop.example", { googleSubject: "g1" });
    expect(proved).toMatchObject({ created: false, linked: true, account: { id: owner.account.id } });
    expect((await accounts.signInWithGoogle(google("g1", "ana@shop.example", false)))?.account.id).toBe(owner.account.id);
  });

  it("never moves a Google identity from one account to another", async () => {
    const { accounts } = setup();
    const ana = await accounts.signInWithGoogle(google("g1", "ana@gmail.com"));
    const budi = await accounts.signInWithEmail("budi@shop.example", { googleSubject: "g1" });
    expect(budi.linked).toBe(false);
    expect((await accounts.signInWithGoogle(google("g1", "ana@gmail.com")))?.account.id).toBe(ana?.account.id);
  });

  it("changes nothing when the proof is for another account than the expected one", async () => {
    const { store, accounts } = setup();
    const ana = await accounts.signInWithEmail("ana@gmail.com");
    const expected = { expect: ana.account.id };
    await expect(accounts.signInWithEmail("new@shop.example", expected)).rejects.toThrow(code("CONFLICT"));
    await expect(accounts.signInWithGoogle(google("g2", "new@gmail.com"), expected)).rejects.toThrow(code("CONFLICT"));
    expect(await store.list("accounts")).toHaveLength(1);
    expect(await store.list("identities")).toHaveLength(1);
  });

  it("keeps a way in: the address stays, and Google can go", async () => {
    const { accounts } = setup();
    const { account } = (await accounts.signInWithGoogle(google("g1", "ana@gmail.com")))!;
    const identities = await accounts.identities(account.id);
    const find = (provider: string) => identities.find((identity) => identity.provider === provider)?.id ?? "";
    await expect(accounts.unlink(account.id, find("email"))).rejects.toThrow(code("CONFLICT"));
    await accounts.unlink(account.id, find("google"));
    expect((await accounts.signInWithEmail("ana@gmail.com")).account.id).toBe(account.id);
    const budi = await accounts.signInWithEmail("budi@shop.example");
    await expect(accounts.unlink(budi.account.id, find("email"))).rejects.toThrow(code("NOT_FOUND"));
  });

  it("changes the address in one step, and only to a free one", async () => {
    const { accounts } = setup();
    const ana = await accounts.signInWithEmail("ana@shop.example");
    await accounts.signInWithEmail("budi@shop.example");
    await expect(accounts.changeEmail(ana.account.id, "budi@shop.example")).rejects.toThrow(code("CONFLICT"));
    expect((await accounts.changeEmail(ana.account.id, "Ana@New.example")).email).toBe("ana@new.example");
    expect(await accounts.findIdByEmail(" Ana@new.example")).toBe(ana.account.id);
    expect(await accounts.findIdByEmail("ana@shop.example")).toBeUndefined();
    expect((await accounts.signInWithEmail("ana@new.example")).account.id).toBe(ana.account.id);
    expect((await accounts.signInWithEmail("ana@shop.example")).account.id).not.toBe(ana.account.id);
  });

  it("removes an account with everything that leads to it", async () => {
    const { store, accounts } = setup();
    const { account } = (await accounts.signInWithGoogle(google("g1", "ana@gmail.com")))!;
    await accounts.remove(account.id);
    await accounts.remove(account.id);
    expect(await accounts.get(account.id)).toBeUndefined();
    expect(await store.list("identities")).toEqual([]);
    const again = await accounts.signInWithGoogle(google("g1", "ana@gmail.com"));
    expect(again).toMatchObject({ created: true });
    expect(again?.account.id).not.toBe(account.id);
  });

  it.each(["", "ana", "ana@shop", "ana@shop.example\nBcc: x@y.example", "аna@shop.example", `${"a".repeat(250)}@shop.example`])(
    "refuses the address %j",
    async (email) => {
      await expect(setup().accounts.signInWithEmail(email)).rejects.toThrow(code("INVALID_ARGUMENTS"));
    },
  );

  it("sweeps only what ran out before today", async () => {
    const { store } = setup();
    const now = Date.parse("2026-12-24T00:30:00.000Z");
    await store.transaction(async (tx) => {
      tx.set("signin_flows", "old", { expiresOn: "2026-12-23" });
      tx.set("sessions", "older", { expiresOn: "2026-12-12" });
      tx.set("sessions", "today", { expiresOn: "2026-12-24" });
    });
    expect(await removeExpiredSignInData(store, now)).toBe(2);
    expect((await store.list("sessions")).map(({ id }) => id)).toEqual(["today"]);
  });
});
