import type { AgentActor, HumanActor } from "@xvois/identity";
import { beforeEach, describe, expect, it } from "vitest";
import { createCheckoutAttribution } from "../../lib/server/checkout-attribution.js";
import { createPlatform, type Platform } from "../../lib/server/platform.js";

let platform: Platform;
let person: HumanActor;
let accountId: string;

beforeEach(async () => {
  platform = createPlatform({
    NODE_ENV: "test",
    XVOIS_STORE: "memory",
    XVOIS_PUBLIC_URL: "http://localhost:3000",
    XVOIS_AUTH_SECRET: "a-secret-for-tests-with-enough-characters",
  });
  accountId = "ana";
  person = { kind: "human", accountId, sessionId: "s", authenticatedAt: Date.now() };
});

const addAgent = () => platform.delegation.registerAgent(person, { name: "Robot", scopes: ["sites:read"], domains: "all" });

describe("platform", () => {
  it("ends the access of agents and closes site setup when an account is deleted", async () => {
    await addAgent();
    expect(await platform.delegation.list(accountId)).toHaveLength(1);
    await platform.signIn.deleteAccount(accountId, "s");
    expect(await platform.delegation.list(accountId)).toHaveLength(0);
    expect(await platform.sites.list(person)).toEqual([]);
  });

  it("unlinks purchases when an account is deleted", async () => {
    await createCheckoutAttribution(platform.store).authorize({
      requestId: "request",
      seller: "merchant.example",
      environment: "production",
      buyerAccountId: accountId,
      offerId: "monthly",
      quoteId: "quote",
      quoteFingerprint: "fingerprint",
      currency: "USD",
      amount: 1900,
    });
    await platform.signIn.deleteAccount(accountId, "s");
    const [attempt] = await platform.store.list("commerce_purchase_attempts");
    expect(attempt.data).toMatchObject({ quoteId: "quote" });
    expect(attempt.data).not.toHaveProperty("buyerAccountId");
  });

  it("lets an agent list sites through the real service, and nothing that needs a person", async () => {
    const agent: AgentActor = { kind: "agent", accountId, clientId: "c", grantId: "g", scopes: ["sites:read"], domains: ["shop.example"] };
    expect(await platform.sites.list(agent)).toEqual([]);
    await expect(platform.sites.publish(agent, "shop.example")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(platform.sites.get({ ...agent, domains: "all" }, "shop.example")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("cleans up expired data in the daily job and goes on when that fails", async () => {
    const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    await platform.store.transaction(async (tx) => tx.set("sessions", "old", { expiresOn: day }));
    await platform.daily();
    expect(await platform.store.get("sessions", "old")).toBeUndefined();
    platform.delegation.removeExpired = async () => {
      throw new Error("offline");
    };
    await expect(platform.daily()).resolves.toMatchObject({ more: false });
  });
});
