import { describe, expect, it } from "vitest";
import { discoverCapabilities, extractPage } from "@xvois/compiler";
import { evaluatePermission, isSafeRegex, publishGate, validateArguments, verifyCapability } from "../src/index.js";

const HTML = `<html><head><title>Test</title></head><body><h1>Hello</h1><p>Some content.</p>
<form action="/send" method="post"><input name="email"></form></body></html>`;

function candidates() {
  return discoverCapabilities([extractPage(HTML, "https://site.example/")], "2026-01-01T00:00:00.000Z").capabilities;
}

describe("publishGate", () => {
  it("rejects unverified candidates", () => {
    const read = candidates().find((capability) => capability.id === "read_site_overview");
    expect(read).toBeDefined();
    expect(publishGate(read!).ok).toBe(false);
  });

  it("allows a verified capability with test evidence", async () => {
    const read = candidates().find((capability) => capability.id === "read_site_overview")!;
    const outcome = await verifyCapability(read, async () => ({ passed: true, note: "Page text read." }));
    expect(outcome.capability.status).toBe("verified");
    expect(publishGate(outcome.capability).ok).toBe(true);
  });

  it("moves a failed test to needs_review", async () => {
    const read = candidates().find((capability) => capability.id === "read_site_overview")!;
    const outcome = await verifyCapability(read, async () => ({ passed: false, note: "Page empty." }));
    expect(outcome.capability.status).toBe("needs_review");
    expect(publishGate(outcome.capability).ok).toBe(false);
  });

  it("does not run a test on a verified or disabled capability", async () => {
    const read = candidates().find((capability) => capability.id === "read_site_overview")!;
    const verified = (await verifyCapability(read, async () => ({ passed: true, note: "OK." }))).capability;
    let called = false;
    const again = await verifyCapability(verified, async () => {
      called = true;
      return { passed: true, note: "Unexpected." };
    });
    expect(called).toBe(false);
    expect(again.capability).toBe(verified);
    expect(again.passed).toBe(false);
  });
});

describe("permission engine", () => {
  it("denies missing scopes deterministically", () => {
    const read = candidates().find((capability) => capability.id === "read_site_overview")!;
    expect(evaluatePermission({ capability: read, grantedScopes: [], userConfirmed: false }).allowed).toBe(false);
    expect(evaluatePermission({ capability: read, grantedScopes: ["site:read"], userConfirmed: false }).allowed).toBe(true);
  });

  it("requires user confirmation for form writes", () => {
    const form = candidates().find((capability) => capability.invocation.kind === "site_action")!;
    const denied = evaluatePermission({ capability: form, grantedScopes: ["site:write"], userConfirmed: false });
    expect(denied.allowed).toBe(false);
    expect(denied.requiresApproval).toBe(true);
    expect(evaluatePermission({ capability: form, grantedScopes: ["site:write"], userConfirmed: true }).allowed).toBe(true);
  });
});

describe("validateArguments", () => {
  it("validates required fields, types and enums", () => {
    const read = candidates().find((capability) => capability.id === "read_site_overview")!;
    expect(validateArguments(read.inputSchema, { topic: "rooms" }).ok).toBe(true);
    expect(validateArguments(read.inputSchema, {}).ok).toBe(false);
    expect(validateArguments(read.inputSchema, { topic: 5 }).ok).toBe(false);
  });

  it("validates integer query arguments", () => {
    const schema = { type: "object", properties: { limit: { type: "integer" } }, required: [], additionalProperties: false };
    expect(validateArguments(schema, { limit: 5 }).ok).toBe(true);
    expect(validateArguments(schema, { limit: 1.5 }).ok).toBe(false);
    expect(validateArguments(schema, { limit: "5" }).ok).toBe(false);
  });

  it("flags unsafe regular expressions from untrusted schemas", () => {
    expect(isSafeRegex("^[a-z]+$")).toBe(true);
    expect(isSafeRegex("^(a+)+$")).toBe(false);
    expect(isSafeRegex("(a*)*")).toBe(false);
    expect(isSafeRegex("a".repeat(300))).toBe(false);
  });
});
