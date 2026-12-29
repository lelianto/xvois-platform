import { describe, expect, it } from "vitest";
import { MemoryStore } from "@xvois/store";
import { type AgentActor, createAuditLog, type HumanActor, authorize, isAllowed, SITE_ACTIONS, type SiteAction } from "../src/index.js";

const now = Date.parse("2026-12-24T08:00:00.000Z");
const human: HumanActor = { kind: "human", accountId: "ana", sessionId: "s", authenticatedAt: now - 60_000 };
const agent: AgentActor = {
  kind: "agent",
  accountId: "ana",
  clientId: "https://assistant.example/client.json",
  grantId: "g",
  scopes: ["sites:read", "sites:refresh", "sites:pause"],
  domains: "all",
};

describe("authorize", () => {
  it("lets no agent do what needs a person, even with every scope", () => {
    const allowed = SITE_ACTIONS.filter((action) => isAllowed(agent, action, { domain: "shop.example", now }));
    expect(allowed).toEqual(["sites.read", "sites.refresh", "sites.pause"]);
  });

  it("needs the scope of the action and a site of the grant", () => {
    const small: AgentActor = { ...agent, scopes: ["sites:read"], domains: ["shop.example"] };
    expect(isAllowed(small, "sites.read", { domain: "shop.example", now })).toBe(true);
    expect(isAllowed(small, "sites.pause", { domain: "shop.example", now })).toBe(false);
    expect(isAllowed(small, "sites.read", { domain: "other.example", now })).toBe(false);
    expect(isAllowed(small, "sites.read", { now })).toBe(false);
  });

  it("asks a person to sign in again for risky steps", () => {
    const earlier = { ...human, authenticatedAt: now - 10 * 60_000 - 1 };
    for (const action of ["sites.remove", "agents.authorize", "account.manage"] as const) {
      expect(isAllowed(human, action, { now })).toBe(true);
      expect(() => authorize(earlier, action, { now })).toThrow(expect.objectContaining({ code: "STEP_UP_REQUIRED" }));
    }
    expect(isAllowed(earlier, "sites.publish", { domain: "shop.example", now })).toBe(true);
    expect(isAllowed({ ...human, authenticatedAt: now + 60_000 }, "sites.remove", { now })).toBe(false);
  });

  it("refuses an action that nobody listed, for everybody", () => {
    for (const actor of [human, agent, { kind: "system", accountId: "ana" } as const]) {
      expect(() => authorize(actor, "sites.unknown" as SiteAction, { now })).toThrow(expect.objectContaining({ code: "FORBIDDEN" }));
    }
  });

  it("lets a scheduled job only read, refresh and pause", () => {
    const job = { kind: "system", accountId: "ana" } as const;
    expect(SITE_ACTIONS.filter((action) => isAllowed(job, action, { domain: "shop.example", now }))).toEqual([
      "sites.read",
      "sites.refresh",
      "sites.pause",
    ]);
  });
});

describe("audit log", () => {
  it("shows an account its own entries, newest first, page by page", async () => {
    let at = now;
    const audit = createAuditLog({ store: new MemoryStore(), now: () => at++ });
    for (let i = 0; i < 5; i += 1) await audit.record({ actor: human, action: "session.created", target: String(i), result: "ok" });
    await audit.record({ actor: { ...agent, accountId: "budi" }, action: "sites.pause", result: "refused", detail: "FORBIDDEN" });
    const first = await audit.list("ana", { limit: 2 });
    expect(first.map(({ target }) => target)).toEqual(["4", "3"]);
    expect((await audit.list("ana", { limit: 10, before: first[1]?.id })).map(({ target }) => target)).toEqual(["2", "1", "0"]);
    expect(await audit.list("budi")).toMatchObject([
      { actor: { kind: "agent", clientId: agent.clientId, grantId: "g" }, action: "sites.pause", result: "refused" },
    ]);
  });
});
