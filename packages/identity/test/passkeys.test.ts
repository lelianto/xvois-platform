import type { XvoisError } from "@xvois/shared";
import { MemoryStore } from "@xvois/store";
import { describe, expect, it } from "vitest";
import { type Account, createAccounts, createFlows, createPasskeys } from "../src/index.js";
import { createAuthenticator } from "./fake-authenticator.js";

const origin = "https://xvois.com";
const rpId = "xvois.com";

async function setup() {
  const store = new MemoryStore();
  const clock = { at: Date.parse("2026-12-24T08:00:00.000Z") };
  const now = () => clock.at;
  const accounts = createAccounts({ store, now });
  const passkeys = createPasskeys({ store, flows: createFlows({ store, now }), publicUrl: origin, now });
  const { account } = await accounts.signInWithEmail("ana@shop.example");
  const { account: budi } = await accounts.signInWithEmail("budi@shop.example");
  const add = async (owner: Account, authenticator = createAuthenticator({ origin, rpId }), name = "Laptop") => {
    const { options, token } = await passkeys.startAdding(owner);
    const passkey = await passkeys.finishAdding({ account: owner, response: authenticator.create(options), name, token });
    return { authenticator, passkey };
  };
  return { store, clock, accounts, passkeys, account, budi, add };
}
const outcome = (promise: Promise<unknown>) =>
  promise.then(
    () => "OK",
    (error: XvoisError) => error.details?.problem ?? error.code,
  );

describe("passkeys", () => {
  it("adds one and signs in with it, without asking who the person is", async () => {
    const { passkeys, account, add, clock } = await setup();
    const { options } = await passkeys.startAdding(account);
    expect(options).toMatchObject({
      rp: { id: rpId, name: "XVOIS" },
      user: { name: account.email },
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      attestation: "none",
    });
    const { authenticator, passkey } = await add(account, undefined, "  Ana's\u0000 laptop ");
    expect(passkey).toEqual({ id: expect.any(String), name: "Ana's laptop", createdAt: "2026-12-24T08:00:00.000Z" });

    clock.at += 60_000;
    const start = await passkeys.startSignIn();
    expect(start.options).toMatchObject({ rpId, userVerification: "required" });
    expect(start.options.allowCredentials ?? []).toEqual([]);
    const signedIn = await passkeys.finishSignIn({ response: authenticator.get(start.options), token: start.token });
    expect(signedIn).toEqual({ accountId: account.id, passkeyId: passkey.id });
    expect(await passkeys.list(account.id)).toEqual([{ ...passkey, lastUsedAt: "2026-12-24T08:01:00.000Z" }]);
  });

  it("refuses an answer that was used before, also with a new challenge", async () => {
    const { passkeys, account, add } = await setup();
    const { authenticator } = await add(account);
    const first = await passkeys.startSignIn();
    const response = authenticator.get(first.options);
    const results = await Promise.all(Array.from({ length: 5 }, () => outcome(passkeys.finishSignIn({ response, token: first.token }))));
    expect(results.filter((result) => result === "OK")).toHaveLength(1);
    const second = await passkeys.startSignIn();
    expect(await outcome(passkeys.finishSignIn({ response, token: second.token }))).toBe("PASSKEY_FAILED");
  });

  it("refuses an answer in another browser, and a late one", async () => {
    const { passkeys, account, add, clock } = await setup();
    const { authenticator } = await add(account);
    const start = await passkeys.startSignIn();
    const response = authenticator.get(start.options);
    expect(await outcome(passkeys.finishSignIn({ response, token: undefined }))).toBe("PASSKEY_FAILED");
    clock.at += 5 * 60_000;
    expect(await outcome(passkeys.finishSignIn({ response, token: start.token }))).toBe("PASSKEY_FAILED");
  });

  it.each([
    ["the page of another site", { origin: "https://xvois.com.evil.example" }],
    ["another subdomain", { origin: "https://shop.xvois.com" }],
    ["a key for another site", { rpId: "evil.example" }],
    ["a device that did not check the person", { userVerified: false }],
    ["a key that belongs to someone else", { userHandle: Buffer.from("someone").toString("base64url") }],
    ["a key that does not name its owner", { userHandle: null }],
  ])("refuses %s", async (_name, options) => {
    const { passkeys, account, add } = await setup();
    const { authenticator } = await add(account);
    const start = await passkeys.startSignIn();
    const response = authenticator.get(start.options, options);
    expect(await outcome(passkeys.finishSignIn({ response, token: start.token }))).toBe("PASSKEY_FAILED");
  });

  it("refuses a copied key: the counter must go up", async () => {
    const { passkeys, account, add } = await setup();
    const { authenticator } = await add(account, createAuthenticator({ origin, rpId, countsUses: true }));
    const use = async (counter: number) => {
      const start = await passkeys.startSignIn();
      return outcome(passkeys.finishSignIn({ response: authenticator.get(start.options, { counter }), token: start.token }));
    };
    expect(await use(5)).toBe("OK");
    expect(await use(5)).toBe("PASSKEY_FAILED");
    expect(await use(3)).toBe("PASSKEY_FAILED");
    expect(await use(0)).toBe("PASSKEY_FAILED");
    const same = await Promise.all([use(6), use(6)]);
    expect(same.sort()).toEqual(["OK", "PASSKEY_FAILED"]);
  });

  it("refuses an unknown key and a changed signature", async () => {
    const { passkeys, account, add } = await setup();
    const { authenticator } = await add(account);
    const stranger = createAuthenticator({ origin, rpId });
    const first = await passkeys.startSignIn();
    expect(await outcome(passkeys.finishSignIn({ response: stranger.get(first.options), token: first.token }))).toBe("PASSKEY_FAILED");
    const second = await passkeys.startSignIn();
    const forged = { ...stranger.get(second.options, { userHandle: Buffer.from(account.id).toString("base64url") }) };
    const response = { ...forged, id: authenticator.credentialId, rawId: authenticator.credentialId };
    expect(await outcome(passkeys.finishSignIn({ response, token: second.token }))).toBe("PASSKEY_FAILED");
  });

  it("confirms only the person who is signed in", async () => {
    const { store, passkeys, account, budi, add } = await setup();
    const own = await add(account);
    const other = await add(budi);
    const before = await store.list("passkeys");
    const start = await passkeys.startSignIn(account.id);
    expect(start.options.allowCredentials?.map(({ id }) => id)).toEqual([own.authenticator.credentialId]);
    const response = other.authenticator.get(start.options);
    expect(await outcome(passkeys.finishSignIn({ response, token: start.token, expect: account.id }))).toBe("OTHER_ACCOUNT");
    expect(await store.list("passkeys")).toEqual(before);
    // With a list of keys the device may leave the owner out.
    const again = await passkeys.startSignIn(account.id);
    const answer = own.authenticator.get(again.options, { userHandle: null });
    expect(await outcome(passkeys.finishSignIn({ response: answer, token: again.token, expect: account.id }))).toBe("OK");
  });

  it("adds a key only for the person who started, once, and never twice", async () => {
    const { passkeys, account, budi, add } = await setup();
    const authenticator = createAuthenticator({ origin, rpId });
    const start = await passkeys.startAdding(account);
    const response = authenticator.create(start.options);
    expect(await outcome(passkeys.finishAdding({ account: budi, response, name: "x", token: start.token }))).toBe("PASSKEY_FAILED");
    expect(await outcome(passkeys.finishAdding({ account, response, name: "x", token: start.token }))).toBe("PASSKEY_FAILED");
    await add(account, authenticator);
    const again = await passkeys.startAdding(account);
    expect(again.options.excludeCredentials?.map(({ id }) => id)).toEqual([authenticator.credentialId]);
    expect(await outcome(add(budi, authenticator))).toBe("CONFLICT");
    expect(await passkeys.list(budi.id)).toEqual([]);
  });

  it.each([
    ["another site", { origin: "https://evil.example" }],
    ["a device that did not check the person", { userVerified: false }],
  ])("does not add a key from %s", async (_name, options) => {
    const { passkeys, account } = await setup();
    const start = await passkeys.startAdding(account);
    const response = createAuthenticator({ origin, rpId }).create(start.options, options);
    expect(await outcome(passkeys.finishAdding({ account, response, name: "x", token: start.token }))).toBe("PASSKEY_FAILED");
  });

  it("keeps at most ten, and removes only own ones", async () => {
    const { passkeys, account, budi, add } = await setup();
    const { authenticator, passkey } = await add(account);
    for (let i = 1; i < 10; i += 1) await add(account);
    expect(await outcome(add(account))).toBe("CONFLICT");
    expect(await passkeys.remove(budi.id, passkey.id)).toBe(false);
    expect(await passkeys.remove(account.id, passkey.id)).toBe(true);
    expect(await passkeys.remove(account.id, passkey.id)).toBe(false);
    expect(await passkeys.list(account.id)).toHaveLength(9);
    const start = await passkeys.startSignIn();
    expect(await outcome(passkeys.finishSignIn({ response: authenticator.get(start.options), token: start.token }))).toBe("PASSKEY_FAILED");
  });

  it("goes away with the account", async () => {
    const { store, accounts, passkeys, account, add } = await setup();
    const { authenticator } = await add(account);
    const pending = await passkeys.startAdding(account);
    await accounts.remove(account.id);
    expect(await store.list("passkeys")).toEqual([]);
    const start = await passkeys.startSignIn();
    expect(await outcome(passkeys.finishSignIn({ response: authenticator.get(start.options), token: start.token }))).toBe("PASSKEY_FAILED");
    const response = createAuthenticator({ origin, rpId }).create(pending.options);
    expect(await outcome(passkeys.finishAdding({ account, response, name: "x", token: pending.token }))).toBe("NOT_FOUND");
  });
});
