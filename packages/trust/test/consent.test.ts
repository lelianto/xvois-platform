import { describe, expect, it } from "vitest";
import { discoverCapabilities, extractPage, type CapabilityDefinition } from "@xvois/compiler";
import {
  DEFAULT_ACTION_POLICY,
  evaluateActionPolicy,
  hashActionArguments,
  resolveActionPolicy,
  signActionConsent,
  verifyActionConsentToken,
  type ActionConsentPayload,
} from "../src/index.js";

const NOW = "2026-01-01T00:00:00.000Z";
const HTML = `<html><head><title>Hotel</title></head><body><h1>Hotel</h1><p>Book a room.</p>
<form action="/book" method="post"><input name="name"><input name="nights"><input name="notes"></form></body></html>`;
const SECRET = "test-signing-secret-0123456789";

function formCapability(): CapabilityDefinition {
  const form = discoverCapabilities([extractPage(HTML, "https://hotel.example/")], NOW).capabilities.find(
    (item) => item.invocation.kind === "site_action",
  );
  if (!form) throw new Error("fixture form missing");
  return form;
}

function payload(overrides: Partial<ActionConsentPayload> = {}): ActionConsentPayload {
  const capability = formCapability();
  return {
    consentId: "consent-1",
    workspaceId: "ws-1",
    taskId: "task-1",
    stepIndex: 0,
    capabilityId: capability.id,
    capabilityVersion: capability.version,
    capabilityFingerprint: "a".repeat(64),
    argsHash: hashActionArguments({ nights: 2, name: "Ada" }),
    issuedAt: NOW,
    expiresAt: "2026-01-01T00:05:00.000Z",
    actor: "Ada",
    ...overrides,
  };
}

describe("action policy", () => {
  it("resolves defaults and requires approval for site_action by default", () => {
    expect(DEFAULT_ACTION_POLICY).toEqual({ requiresApproval: true, consentTtlSeconds: 300, maxAttempts: 1 });
    expect(resolveActionPolicy(undefined)).toMatchObject({ requiresApproval: true, consentTtlSeconds: 300, maxAttempts: 1 });
    expect(resolveActionPolicy({ consentTtlSeconds: 99999 }).consentTtlSeconds).toBe(3600);
    expect(resolveActionPolicy({ consentTtlSeconds: 0 }).consentTtlSeconds).toBe(1);
    const decision = evaluateActionPolicy(formCapability(), { name: "Ada" });
    expect(decision.allowed).toBe(true);
    expect(decision.requiresApproval).toBe(true);
  });

  it("can explicitly opt out of approval but still requires approval for non-low-risk capabilities", () => {
    const capability = formCapability();
    const lowRisk: CapabilityDefinition = {
      ...capability,
      riskLevel: "low",
      permissions: capability.permissions.map((permission) => ({ ...permission, requiresApproval: false })),
    };
    expect(evaluateActionPolicy(lowRisk, { name: "Ada" }, { requiresApproval: false })).toMatchObject({
      allowed: true,
      requiresApproval: false,
    });
    expect(evaluateActionPolicy(capability, { name: "Ada" }, { requiresApproval: false }).requiresApproval).toBe(true);
  });

  it("enforces policy input limits and rejects non-action or high-risk capabilities", () => {
    const capability = formCapability();
    const policy = {
      inputLimits: {
        nights: { minimum: 1, maximum: 5 },
        name: { maxLength: 10 },
      },
    };
    expect(evaluateActionPolicy(capability, { name: "Ada", nights: 3 }, policy).allowed).toBe(true);

    const tooMany = evaluateActionPolicy(capability, { name: "Ada", nights: 9 }, policy);
    expect(tooMany.allowed).toBe(false);
    expect(tooMany.reasons.join(" ")).toMatch(/nights/i);
    expect(evaluateActionPolicy(capability, { name: "Ada", nights: 0 }, policy).allowed).toBe(false);
    expect(evaluateActionPolicy(capability, { name: "A very long name", nights: 2 }, policy).allowed).toBe(false);

    const read = discoverCapabilities([extractPage(HTML, "https://hotel.example/")], NOW).capabilities.find(
      (item) => item.id === "read_site_overview",
    );
    expect(read).toBeDefined();
    expect(evaluateActionPolicy(read!, {}).allowed).toBe(false);
    expect(evaluateActionPolicy({ ...capability, riskLevel: "high" }, { name: "Ada" }).allowed).toBe(false);
  });
});

describe("action consent tokens", () => {
  it("hashes arguments canonically independent of key order", () => {
    expect(hashActionArguments({ b: 2, a: { y: 1, x: 2 } })).toBe(hashActionArguments({ a: { x: 2, y: 1 }, b: 2 }));
    expect(hashActionArguments({ name: "Ada" })).not.toBe(hashActionArguments({ name: "Bob" }));
  });

  it("signs and verifies tokens bound to workspace, task, step, capability, args and expiry", () => {
    const data = payload();
    const token = signActionConsent(data, SECRET);
    expect(token.split(".")).toHaveLength(2);
    const verified = verifyActionConsentToken(token, { secret: SECRET, expected: data, now: NOW });
    expect(verified).toEqual({ valid: true, reasons: [], payload: data });

    const wrongArgs = verifyActionConsentToken(token, {
      secret: SECRET,
      expected: { argsHash: hashActionArguments({ name: "Bob", nights: 2 }) },
      now: NOW,
    });
    expect(wrongArgs.valid).toBe(false);
    expect(wrongArgs.reasons.join(" ")).toMatch(/args/i);

    const wrongTask = verifyActionConsentToken(token, { secret: SECRET, expected: { taskId: "task-2" }, now: NOW });
    expect(wrongTask.valid).toBe(false);
    expect(wrongTask.reasons.join(" ")).toMatch(/task/i);
  });

  it("rejects tampered, malformed, wrong-secret and expired tokens", () => {
    const token = signActionConsent(payload(), SECRET);
    const [body, signature] = token.split(".");
    const decoded = JSON.parse(Buffer.from(body ?? "", "base64url").toString("utf8")) as ActionConsentPayload;
    const tamperedBody = Buffer.from(JSON.stringify({ ...decoded, actor: "Mallory" }), "utf8").toString("base64url");
    expect(verifyActionConsentToken(`${tamperedBody}.${signature}`, { secret: SECRET, now: NOW }).valid).toBe(false);
    expect(verifyActionConsentToken(token, { secret: "wrong-secret", now: NOW }).valid).toBe(false);
    expect(verifyActionConsentToken("not-a-token", { secret: SECRET, now: NOW }).valid).toBe(false);

    const expired = verifyActionConsentToken(token, { secret: SECRET, now: "2026-01-01T00:06:00.000Z" });
    expect(expired.valid).toBe(false);
    expect(expired.reasons.join(" ")).toMatch(/expired/i);

    const futureIssued = verifyActionConsentToken(signActionConsent(payload({ issuedAt: "2026-01-01T00:10:00.000Z" }), SECRET), {
      secret: SECRET,
      now: NOW,
    });
    expect(futureIssued.valid).toBe(false);
  });
});
