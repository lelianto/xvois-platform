import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore, SqliteStore } from "@xvois/store";
import { describe, expect, it } from "vitest";
import { createCheckoutAttribution } from "../../lib/server/checkout-attribution";

const approval = {
  requestId: "00000000-0000-4000-8000-000000000001",
  seller: "merchant.example",
  environment: "production" as const,
  buyerAccountId: "buyer-one",
  offerId: "monthly",
  quoteId: "quote-one",
  quoteFingerprint: "approved-quote-fingerprint",
  currency: "USD",
  amount: 1900,
};
const sessionId = "seller-session-one";
const orderId = "seller-order-one";

function world() {
  return createCheckoutAttribution(new MemoryStore(), () => new Date("2026-12-30T08:00:00Z"));
}

describe("checkout attribution", () => {
  it("binds the approval before creating a seller checkout and preserves it on retry", async () => {
    const ledger = world();
    expect(await ledger.authorize(approval)).toBe(true);
    expect(await ledger.authorize(approval)).toBe(true);
    expect(await ledger.authorize({ ...approval, buyerAccountId: "buyer-two" })).toBe(false);
    expect(await ledger.authorize({ ...approval, quoteFingerprint: "changed-terms" })).toBe(false);
    expect(await ledger.authorize({ ...approval, amount: 2900 })).toBe(false);
    expect(await ledger.bind({ ...approval, requestId: "missing" }, sessionId)).toBe(false);
    expect(await ledger.bind(approval, sessionId)).toBe(true);
    expect(await ledger.bind(approval, sessionId)).toBe(true);
    expect(await ledger.bind(approval, "replacement-session")).toBe(false);
  });

  it("counts one matching completed order under concurrent and delayed status reads", async () => {
    const ledger = world();
    await ledger.authorize(approval);
    await ledger.bind(approval, sessionId);
    const expected = { ...approval, checkoutId: sessionId, orderId };
    expect(await ledger.complete({ ...expected, amount: 2900 })).toBeUndefined();
    expect(await ledger.complete({ ...expected, checkoutId: "other-checkout" })).toBeUndefined();
    const [first, retry] = await Promise.all([ledger.complete(expected), ledger.complete(expected)]);
    expect(first).toMatchObject({ environment: "production", id: expect.any(String) });
    expect(retry).toEqual(first);
    expect(await ledger.complete({ ...expected, orderId: "replacement-order" })).toBeUndefined();

    const otherApproval = { ...approval, requestId: "00000000-0000-4000-8000-000000000002" };
    await ledger.authorize(otherApproval);
    expect(await ledger.bind(otherApproval, sessionId)).toBe(false);
    expect(await ledger.bind(otherApproval, "seller-session-two")).toBe(true);
    expect(await ledger.complete({ ...expected, checkoutId: "seller-session-two" })).toBeUndefined();
    expect(await ledger.successful({ from: "2026-12-30", until: "2026-12-31" })).toBe(1);
    expect(await ledger.successful({ from: "2026-12-31", until: "2027-01-01" })).toBe(0);
  });

  it("measures completed external-agent purchases against all matured authorized attempts", async () => {
    let time = new Date("2026-12-01T00:00:00Z");
    const ledger = createCheckoutAttribution(new MemoryStore(), () => time);
    const external = { ...approval, buyerAgent: "partner-reader", independent: true };
    await ledger.authorize(external);
    await ledger.bind(external, sessionId);
    await ledger.authorize({ ...external, requestId: "external-unresolved" });
    await ledger.authorize({ ...approval, requestId: "vois-request" });
    await ledger.authorize({ ...external, requestId: "sandbox-request", environment: "sandbox" });
    time = new Date("2026-12-02T00:00:00Z");
    await ledger.complete({ ...external, checkoutId: sessionId, orderId });
    time = new Date("2026-12-10T00:00:00Z");
    await ledger.authorize({ ...external, requestId: "external-unmatured" });
    expect(await ledger.crossAgentRate({ from: "2026-12-01", until: "2026-12-11", days: 7 })).toEqual({
      successful: 1,
      authorized: 2,
      rate: 0.5,
    });
  });

  it("unlinks a deleted buyer and keeps the proof of the order", async () => {
    const store = new MemoryStore();
    const ledger = createCheckoutAttribution(store, () => new Date("2026-12-30T08:00:00Z"));
    const open = { ...approval, requestId: "still-open" };
    const other = { ...approval, requestId: "other-buyer", buyerAccountId: "buyer-two" };
    for (const [entry, session] of [
      [approval, sessionId],
      [open, "open-session"],
      [other, "other-session"],
    ] as const) {
      await ledger.authorize(entry);
      await ledger.bind(entry, session);
    }
    await ledger.complete({ ...approval, checkoutId: sessionId, orderId });

    await ledger.forgetBuyer("buyer-one");
    await ledger.forgetBuyer("buyer-one");
    await ledger.complete({ ...open, checkoutId: "open-session", orderId: "late-order" });

    const attempts = await store.list("commerce_purchase_attempts");
    const orders = await store.list("commerce_verified_orders");
    expect(attempts).toHaveLength(3);
    expect(orders).toHaveLength(2);
    expect(JSON.stringify([attempts, orders])).not.toContain("buyer-one");
    expect(JSON.stringify(attempts)).toContain("buyer-two");
    expect(await ledger.successful({ from: "2026-12-30", until: "2026-12-31" })).toBe(2);
    expect(await ledger.authorize(approval)).toBe(false);
  });

  it("excludes sandbox and sessions without a recorded approval from production totals", async () => {
    const ledger = world();
    const sandbox = { ...approval, environment: "sandbox" as const };
    await ledger.authorize(sandbox);
    await ledger.bind(sandbox, sessionId);
    const evidence = { ...sandbox, checkoutId: sessionId, orderId };
    expect(await ledger.complete({ ...evidence, environment: "production" })).toBeUndefined();
    expect(await ledger.complete(evidence)).toMatchObject({ environment: "sandbox" });
    expect(await ledger.successful({ from: "2026-12-30", until: "2026-12-31" })).toBe(0);
    expect(await ledger.successful({ seller: "merchant.example", from: "2026-12-30", until: "2026-12-31" })).toBe(0);
  });

  it("reconciles orders without a browser and keeps a seller outage eligible for retries", async () => {
    const ledger = world();
    await ledger.authorize(approval);
    await ledger.bind(approval, sessionId);
    const second = { ...approval, requestId: "00000000-0000-4000-8000-000000000002" };
    await ledger.authorize(second);
    await ledger.bind(second, "closed-checkout");
    const read = async ({ checkoutId }: { checkoutId: string }) => {
      if (checkoutId === sessionId) throw new Error("seller unavailable");
      return { status: "closed" as const };
    };
    expect(await ledger.reconcile(read)).toEqual({ checked: 2, verified: 0, closed: 1, retry: 1 });
    expect(await ledger.reconcile(async () => ({ status: "confirmed", orderId }))).toEqual({
      checked: 1,
      verified: 1,
      closed: 0,
      retry: 0,
    });
    expect(await ledger.successful({ from: "2026-12-30", until: "2026-12-31" })).toBe(1);
    expect(await ledger.reconcile(read)).toEqual({ checked: 0, verified: 0, closed: 0, retry: 0 });
  });

  it("recovers checkout attribution and the production count after the store reopens", async () => {
    const dir = await mkdtemp(join(tmpdir(), "xvois-attribution-"));
    const file = join(dir, "attribution.sqlite");
    const now = () => new Date("2026-12-30T08:00:00Z");
    let store = new SqliteStore(file);
    try {
      let ledger = createCheckoutAttribution(store, now);
      expect(await ledger.authorize(approval)).toBe(true);
      expect(await ledger.bind(approval, sessionId)).toBe(true);
      await store.close();
      store = new SqliteStore(file);
      ledger = createCheckoutAttribution(store, now);
      expect(await ledger.reconcile(async () => ({ status: "confirmed", orderId }))).toMatchObject({ verified: 1 });
      expect(await ledger.successful({ from: "2026-12-30", until: "2026-12-31" })).toBe(1);
    } finally {
      await store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
