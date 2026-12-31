import { createHash } from "node:crypto";
import { MemoryStore } from "@xvois/store";
import { describe, expect, it } from "vitest";
import { buyerCheckoutClient, createBuyerCheckouts } from "../../lib/server/buyer-checkout";

const token = "test-token-with-enough-length-for-the-fixture";
const config = JSON.stringify({
  "partner-reader": {
    tokenHash: createHash("sha256").update(token).digest("hex"),
    sellers: ["shop.example"],
    independentSellers: ["shop.example"],
  },
});

describe("registered buyer checkout", () => {
  it("authenticates a registered client only for an allowed seller", () => {
    expect(buyerCheckoutClient(config, `Bearer ${token}`, "shop.example")).toEqual({ id: "partner-reader", independent: true });
    expect(buyerCheckoutClient(config, `Bearer ${token}`, "unlisted.example")).toBeUndefined();
    expect(buyerCheckoutClient(config, "Bearer wrong", "shop.example")).toBeUndefined();
  });

  it("reuses a checkout link for a retry and rejects changing its quote", async () => {
    const checkouts = createBuyerCheckouts(new MemoryStore());
    const approval = { buyerAgent: "partner-reader", seller: "shop.example", messageId: "same-request", quoteHash: "approved-quote" };
    const expires = new Date(Date.now() + 60_000).toISOString();
    const first = await checkouts.prepare(approval, expires);
    expect(first?.id).toBeTruthy();
    expect(await checkouts.prepare(approval, expires)).toEqual(first);
    expect(await checkouts.prepare({ ...approval, quoteHash: "changed-terms" }, expires)).toBeUndefined();
    expect(await checkouts.read(first!.id)).toMatchObject(approval);
    expect(await checkouts.read("unknown")).toBeUndefined();
  });
});
