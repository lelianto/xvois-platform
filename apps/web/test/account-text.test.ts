import type { AuditEntry } from "@xvois/identity/contract";
import { describe, expect, it } from "vitest";
import { localPath } from "@/components/account/navigate";
import { activityText } from "@/components/account/text";

describe("the page to open after signing in", () => {
  it("keeps a path of this site with its query", () => {
    expect(localPath("/oauth/authorize?client_id=https%3A%2F%2Fa.example&state=1")).toBe(
      "/oauth/authorize?client_id=https%3A%2F%2Fa.example&state=1",
    );
  });

  it.each([
    undefined,
    ["/a", "/b"],
    "",
    "sites",
    "https://evil.example",
    "//evil.example",
    "/\\evil.example",
    "/\t/evil.example",
    "/.//evil.example",
    "/x/..//evil.example",
    "javascript:alert(1)",
    "/signin?next=/account",
    "/api/auth/signout",
  ])("replaces %j", (value) => {
    expect(localPath(value)).toBe("/sites");
  });
});

describe("activity in plain sentences", () => {
  const entry = (part: Partial<AuditEntry>): AuditEntry => ({
    id: "1",
    at: "2026-12-24T08:00:00.000Z",
    accountId: "a",
    actor: { kind: "human" },
    action: "session.created",
    result: "ok",
    ...part,
  });
  const names = new Map([["g1", "Claude"]]);

  it("says who did what", () => {
    expect(activityText(entry({}), names)).toBe("You signed in.");
    expect(activityText(entry({ action: "sites.pause", target: "a.com", actor: { kind: "agent", grantId: "g1" } }), names)).toBe(
      "Claude took the agent of a.com offline.",
    );
    expect(activityText(entry({ action: "sites.refresh", target: "a.com", actor: { kind: "system" } }), names)).toBe(
      "XVOIS read a.com again.",
    );
    expect(activityText(entry({ action: "sites.updates", target: "a.com" }), names)).toBe("You changed the automatic updates of a.com.");
  });

  it("does not present a refused or failed step as done", () => {
    const refused = entry({ action: "sites.publish", target: "a.com", actor: { kind: "agent", grantId: "gone" }, result: "refused" });
    expect(activityText(refused, names)).toBe("An agent tried to put the agent of a.com online, but it was not allowed.");
    expect(activityText(entry({ action: "passkey.added", result: "failed", detail: "PASSKEY_FAILED" }), names)).toBe(
      "You tried to add a passkey, but it did not work.",
    );
    const early = entry({ action: "grant.rotated", target: "g1", result: "refused", detail: "STEP_UP_REQUIRED" });
    expect(activityText(early, names)).toBe("You tried to make a new secret for Claude, but had to sign in again first.");
  });

  it("names agents and never shows an id", () => {
    const id = "0f3a9c";
    const text = (part: Partial<AuditEntry>) => activityText(entry(part), names);
    expect(text({ action: "grant.created", target: "g1" })).toBe("You gave Claude access.");
    expect(text({ action: "grant.created", target: id, detail: "https://b.example/client.json" })).toBe("You gave b.example access.");
    expect(text({ action: "grant.revoked", target: id })).toBe("You disconnected an agent.");
    expect(text({ action: "grant.revoked", target: id, actor: { kind: "agent", grantId: id, clientId: "https://b.example/c" } })).toBe(
      "The access of b.example ended.",
    );
    expect(text({ action: "session.ended", target: id })).toBe("You signed out a device.");
    expect(text({ action: "session.ended", target: "others" })).toBe("You signed out all other devices.");
    expect(text({ action: "passkey.removed", target: id })).toBe("You removed a passkey.");
    expect(text({ action: "something.new", target: id })).toBe("You: something new, done.");
    expect(text({ action: "signin.failed", actor: { kind: "system" }, result: "failed" })).toBe("A sign-in to this account did not work.");
  });

  it("still reads well for an action it does not know", () => {
    expect(activityText(entry({ action: "sites.name_changed", target: "a.com" }), names)).toBe("You: sites name changed (a.com), done.");
    expect(activityText(entry({ action: "constructor" }), names)).toBe("You: constructor, done.");
  });
});
