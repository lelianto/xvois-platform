import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildAgentBundle, discoverCapabilities, extractPage, type CapabilityDefinition } from "@xvois/compiler";
import { buildOawArtifacts } from "@xvois/protocol-adapters";
import { hashVerificationToken } from "@xvois/trust";
import { ControlPlane, type AuthContext, type ControlPlaneOptions, type HandlerHttpRequest, type HandlerTransport } from "../src/index.js";

const SITE_URL = "https://hotel.example/";
const SITE_DOMAIN = "hotel.example";
const TOKEN = "xvois-token-0123456789abcdef";
const NOW = "2026-01-01T00:00:00.000Z";
const HTML = `<html><head><title>Harbor Hotel</title></head><body><h1>Harbor Hotel</h1><p>Rooms from 80 USD.</p>
<form action="/book" method="post"><input name="name"><input name="nights"><input name="notes"></form></body></html>`;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "xvois-control-"));
  dirs.push(dir);
  return dir;
}

function formCapability(overrides: Partial<CapabilityDefinition> = {}): CapabilityDefinition {
  const form = discoverCapabilities([extractPage(HTML, SITE_URL)], NOW).capabilities.find((item) => item.invocation.kind === "site_action");
  if (!form) throw new Error("fixture form missing");
  return {
    ...form,
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Guest name." },
        nights: { type: "integer", description: "Number of nights." },
        notes: { type: "string", description: "Optional notes." },
      },
      required: ["name"],
      additionalProperties: false,
    },
    ...overrides,
  };
}

function bundleFiles(capabilities: CapabilityDefinition[] = [formCapability()]): Record<string, string> {
  const bundle = buildAgentBundle({
    site: { url: SITE_URL, title: "Harbor Hotel" },
    capabilities,
    publishable: (capability) => capability.id === "read_site_overview",
    generatedAt: NOW,
  });
  return buildOawArtifacts(bundle).files;
}

interface Harness {
  cp: ControlPlane;
  owner: AuthContext;
  agent: AuthContext;
  ownerToken: string;
  agentToken: string;
  dataDir: string;
  clock: { now: string };
  handlerCalls: HandlerHttpRequest[];
  formId: string;
}

async function setup(overrides: Partial<ControlPlaneOptions> = {}, capabilities?: CapabilityDefinition[]): Promise<Harness> {
  const dataDir = tempDir();
  const clock = { now: NOW };
  const handlerCalls: HandlerHttpRequest[] = [];
  const handlerTransport: HandlerTransport =
    overrides.handlerTransport ??
    (async (request) => {
      handlerCalls.push(request);
      return {
        status: 200,
        contentType: "application/json",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ok: true, bookingId: `booking_${handlerCalls.length}`, received: JSON.parse(request.body ?? "{}") }),
      };
    });
  const cp = new ControlPlane({
    dataDir,
    now: () => clock.now,
    domainToken: () => TOKEN,
    fetchText: async (url) => {
      if (url === "https://hotel.example/.well-known/xvois-domain-verification.txt") {
        return { status: 200, text: `xvois-domain-verification=${TOKEN}` };
      }
      return { status: 404, text: "" };
    },
    ...overrides,
    handlerTransport,
  });
  const boot = cp.bootstrapWorkspace("Test Workspace");
  const owner = cp.authenticate(boot.ownerToken);
  const agent = cp.authenticate(boot.agentToken);
  if (!owner || !agent) throw new Error("auth failed");
  const caps = capabilities ?? [formCapability()];
  cp.installBundle(owner, bundleFiles(caps));
  await cp.verifyDomain(owner, { siteUrl: SITE_URL, token: TOKEN, method: "well-known" });
  const formId = caps.find((item) => item.invocation.kind === "site_action")?.id ?? "submit_form_missing";
  return { cp, owner, agent, ownerToken: boot.ownerToken, agentToken: boot.agentToken, dataDir, clock, handlerCalls, formId };
}

async function registerDefaultHandler(harness: Harness) {
  return harness.cp.registerHandler(harness.owner, {
    capabilityId: harness.formId,
    url: "https://hotel.example/book",
    method: "POST",
    owner: "Ada",
  });
}

describe("control plane auth, bundles, domains and handlers", () => {
  it("bootstraps workspace tokens and enforces owner vs agent roles", async () => {
    const harness = await setup();
    expect(harness.cp.authenticate("bad-token")).toBeUndefined();
    expect(harness.owner.role).toBe("owner");
    expect(harness.agent.role).toBe("agent");
    expect(() => harness.cp.installBundle(harness.agent, bundleFiles())).toThrowError(/owner/i);
    await expect(harness.cp.verifyDomain(harness.agent, { siteUrl: SITE_URL, token: TOKEN })).rejects.toThrowError(/owner/i);

    const handler = await registerDefaultHandler(harness);
    expect(handler).toMatchObject({ capabilityId: harness.formId, method: "POST", url: "https://hotel.example/book", active: true });
    expect(handler.approval).toMatchObject({ capabilityId: harness.formId, domain: SITE_DOMAIN, owner: "Ada" });
    expect(() =>
      harness.cp.registerHandler(harness.agent, { capabilityId: harness.formId, url: "https://hotel.example/book", owner: "Ada" }),
    ).toThrowError(/owner/i);
    expect(() => harness.cp.setPolicy(harness.agent, harness.formId, { requiresApproval: true })).toThrowError(/owner/i);
  });

  it("verifies domains and requires verified site and handler domains before registering a handler", async () => {
    const dataDir = tempDir();
    const clock = { now: NOW };
    const cp = new ControlPlane({
      dataDir,
      now: () => clock.now,
      domainToken: () => TOKEN,
      fetchText: async (url) => {
        if (url.includes("hotel.example")) return { status: 200, text: `xvois-domain-verification=${TOKEN}` };
        if (url.includes("other.example")) return { status: 200, text: "xvois-domain-verification=other-token-0123456789" };
        return { status: 404, text: "" };
      },
    });
    const boot = cp.bootstrapWorkspace("Domain test");
    const owner = cp.authenticate(boot.ownerToken)!;
    cp.installBundle(owner, bundleFiles());

    expect(() =>
      cp.registerHandler(owner, { capabilityId: formCapability().id, url: "https://hotel.example/book", owner: "Ada" }),
    ).toThrowError(/not verified/i);

    await expect(cp.verifyDomain(owner, { siteUrl: SITE_URL, token: "wrong-token-0123456789abcdef" })).rejects.toMatchObject({
      code: "DOMAIN_VERIFICATION_FAILED",
    });
    const record = await cp.verifyDomain(owner, { siteUrl: SITE_URL, token: TOKEN });
    expect(record).toMatchObject({ domain: SITE_DOMAIN, tokenHash: hashVerificationToken(TOKEN), verifiedAt: NOW });

    expect(() =>
      cp.registerHandler(owner, { capabilityId: formCapability().id, url: "https://other.example/book", owner: "Ada" }),
    ).toThrowError(/not verified/i);
  });

  it("validates bundles on install and lists action capabilities with handler and policy metadata", async () => {
    const harness = await setup();
    expect(() => harness.cp.installBundle(harness.owner, { "agent-manifest.json": "{}" })).toThrowError(/valid|invalid|missing/i);
    const before = harness.cp.listActions(harness.owner);
    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({
      capabilityId: harness.formId,
      riskLevel: "medium",
      ownerApproved: false,
    });
    expect(before[0]?.handler).toBeUndefined();
    expect(before[0]?.policy.requiresApproval).toBe(true);

    await registerDefaultHandler(harness);
    harness.cp.setPolicy(harness.owner, harness.formId, {
      consentTtlSeconds: 120,
      inputLimits: { nights: { minimum: 1, maximum: 5 } },
    });
    const after = harness.cp.listActions(harness.owner);
    expect(after[0]).toMatchObject({
      ownerApproved: true,
      policy: { requiresApproval: true, consentTtlSeconds: 120, maxAttempts: 1, inputLimits: { nights: { minimum: 1, maximum: 5 } } },
      handler: { method: "POST", url: "https://hotel.example/book", active: true },
    });
    expect(after[0]?.inputSchema).toBeDefined();
    expect(harness.cp.listHandlers(harness.owner)).toHaveLength(1);
    expect(harness.cp.listBundles(harness.owner)[0]?.heldBack).toBe(1);
  });
});

describe("durable action workflows, consent, idempotency and receipts", () => {
  it("pauses for consent, executes the owner-registered handler after approval, and stores receipts and audit", async () => {
    const harness = await setup();
    await registerDefaultHandler(harness);
    harness.cp.setPolicy(harness.owner, harness.formId, { requiresApproval: true, consentTtlSeconds: 60 });

    const task = await harness.cp.startTask(harness.agent, {
      steps: [{ capabilityId: harness.formId, args: { name: "Ada", nights: 2, notes: "Window" } }],
      requestedBy: "agent-1",
    });
    expect(task.status).toBe("awaiting_consent");
    expect(task.steps[0]?.status).toBe("awaiting_consent");
    expect(task.pendingConsent).toMatchObject({
      status: "pending",
      capabilityId: harness.formId,
      taskId: task.id,
      stepIndex: 0,
      expiresAt: "2026-01-01T00:01:00.000Z",
    });
    expect(task.pendingConsent?.summary.capabilityName).toContain("Submit form");
    expect(task.pendingConsent?.summary.arguments).toEqual({ name: "Ada", nights: 2, notes: "Window" });
    expect(harness.handlerCalls).toHaveLength(0);

    const consentId = task.pendingConsent?.id;
    if (!consentId) throw new Error("missing consent");
    await expect(harness.cp.decideConsent(harness.agent, consentId, "approve", "Agent")).rejects.toThrowError(/owner/i);

    const completed = await harness.cp.decideConsent(harness.owner, consentId, "approve", "Ada");
    expect(completed.status).toBe("completed");
    expect(completed.pendingConsent).toBeUndefined();
    expect(completed.steps[0]?.status).toBe("succeeded");
    expect(completed.receipts).toHaveLength(1);
    expect(completed.receipts[0]).toMatchObject({ handlerId: expect.any(String), httpStatus: 200, contentType: "application/json" });
    expect(completed.receipts[0]?.bodyPreview).toContain("booking_1");
    expect(harness.handlerCalls).toHaveLength(1);
    const call = harness.handlerCalls[0];
    expect(call?.method).toBe("POST");
    expect(call?.url).toBe("https://hotel.example/book");
    expect(JSON.parse(call?.body ?? "{}")).toMatchObject({
      capabilityId: harness.formId,
      arguments: { name: "Ada", nights: 2, notes: "Window" },
      taskId: task.id,
      stepIndex: 0,
      idempotencyKey: `${task.id}:0`,
    });
    expect(call?.headers?.["idempotency-key"]).toBe(`${task.id}:0`);

    await expect(harness.cp.decideConsent(harness.owner, consentId, "approve", "Ada")).rejects.toMatchObject({ code: "CONFLICT" });
    expect(harness.handlerCalls).toHaveLength(1);

    const audits = harness.cp.listAudit(harness.owner, 50).map((entry) => entry.action);
    expect(audits).toEqual(
      expect.arrayContaining(["task.created", "consent.requested", "consent.approved", "step.succeeded", "task.completed"]),
    );
  });

  it("supports deny, cancel, expiry, policy input limits and argument validation", async () => {
    const harness = await setup();
    await registerDefaultHandler(harness);
    harness.cp.setPolicy(harness.owner, harness.formId, {
      requiresApproval: true,
      consentTtlSeconds: 30,
      inputLimits: { nights: { minimum: 1, maximum: 5 } },
    });

    await expect(
      harness.cp.startTask(harness.agent, { steps: [{ capabilityId: harness.formId, args: { name: "Ada", nights: 9 } }] }),
    ).rejects.toMatchObject({ code: "ACTION_FAILED" });
    await expect(
      harness.cp.startTask(harness.agent, { steps: [{ capabilityId: harness.formId, args: { name: 5 } }] }),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });

    const deniedTask = await harness.cp.startTask(harness.agent, {
      steps: [{ capabilityId: harness.formId, args: { name: "Ada", nights: 1 } }],
    });
    const deniedConsent = deniedTask.pendingConsent?.id ?? "";
    const denied = await harness.cp.decideConsent(harness.owner, deniedConsent, "deny", "Ada");
    expect(denied.status).toBe("canceled");
    expect(denied.pendingConsent).toBeUndefined();
    expect(harness.handlerCalls).toHaveLength(0);
    expect(harness.cp.getConsent(harness.owner, deniedConsent).status).toBe("denied");

    const cancelledTask = await harness.cp.startTask(harness.agent, {
      steps: [{ capabilityId: harness.formId, args: { name: "Ada", nights: 1 } }],
    });
    const cancelled = harness.cp.cancelTask(harness.agent, cancelledTask.id);
    expect(cancelled.status).toBe("canceled");
    await expect(harness.cp.decideConsent(harness.owner, cancelledTask.pendingConsent!.id, "approve", "Ada")).rejects.toMatchObject({
      code: "CONFLICT",
    });

    const expiringTask = await harness.cp.startTask(harness.agent, {
      steps: [{ capabilityId: harness.formId, args: { name: "Ada", nights: 1 } }],
    });
    harness.clock.now = "2026-01-01T00:01:00.000Z";
    await expect(harness.cp.decideConsent(harness.owner, expiringTask.pendingConsent!.id, "approve", "Ada")).rejects.toMatchObject({
      code: "CONSENT_EXPIRED",
    });
    expect(harness.handlerCalls).toHaveLength(0);
  });

  it("deduplicates tasks by idempotency key and supports multi-step workflows with separate consents", async () => {
    const harness = await setup();
    await registerDefaultHandler(harness);

    const first = await harness.cp.startTask(harness.agent, {
      steps: [{ capabilityId: harness.formId, args: { name: "Ada", nights: 1 } }],
      idempotencyKey: "order-123",
    });
    const duplicate = await harness.cp.startTask(harness.agent, {
      steps: [{ capabilityId: harness.formId, args: { name: "Ada", nights: 1 } }],
      idempotencyKey: "order-123",
    });
    expect(duplicate.id).toBe(first.id);

    const workflow = await harness.cp.startTask(harness.agent, {
      steps: [
        { capabilityId: harness.formId, args: { name: "Ada", nights: 1 } },
        { capabilityId: harness.formId, args: { name: "Grace", nights: 2 } },
      ],
    });
    expect(workflow.status).toBe("awaiting_consent");
    expect(workflow.pendingConsent?.stepIndex).toBe(0);
    expect(harness.handlerCalls).toHaveLength(0);
    const afterFirst = await harness.cp.decideConsent(harness.owner, workflow.pendingConsent!.id, "approve", "Ada");
    expect(afterFirst.steps[0]?.status).toBe("succeeded");
    expect(afterFirst.status).toBe("awaiting_consent");
    expect(afterFirst.receipts).toHaveLength(1);
    expect(harness.handlerCalls).toHaveLength(1);
    expect(afterFirst.pendingConsent?.stepIndex).toBe(1);
    expect(afterFirst.pendingConsent?.id).not.toBe(workflow.pendingConsent?.id);

    const secondConsentTask = harness.cp.getTask(harness.agent, workflow.id);
    expect(secondConsentTask.status).toBe("awaiting_consent");
    expect(secondConsentTask.pendingConsent?.stepIndex).toBe(1);
    const completed = await harness.cp.decideConsent(harness.owner, secondConsentTask.pendingConsent!.id, "approve", "Ada");
    expect(completed.status).toBe("completed");
    expect(completed.receipts).toHaveLength(2);
    expect(harness.handlerCalls).toHaveLength(2);
    expect(harness.handlerCalls.map((call) => call.stepIndex)).toEqual([0, 1]);
  });

  it("runs immediately when approval is explicitly disabled for a low-risk action", async () => {
    const lowRisk = formCapability({
      riskLevel: "low",
      permissions: formCapability().permissions.map((permission) => ({ ...permission, requiresApproval: false })),
    });
    const harness = await setup({}, [lowRisk]);
    await registerDefaultHandler(harness);
    harness.cp.setPolicy(harness.owner, harness.formId, { requiresApproval: false });
    const task = await harness.cp.startTask(harness.agent, {
      steps: [{ capabilityId: harness.formId, args: { name: "Ada", nights: 1 } }],
    });
    expect(task.status).toBe("completed");
    expect(task.receipts).toHaveLength(1);
    expect(harness.handlerCalls).toHaveLength(1);
  });

  it("persists workspaces, handlers, tasks, receipts, consents and audit across restarts", async () => {
    const harness = await setup();
    await registerDefaultHandler(harness);
    const task = await harness.cp.startTask(harness.agent, {
      steps: [{ capabilityId: harness.formId, args: { name: "Ada", nights: 1 } }],
    });
    const completed = await harness.cp.decideConsent(harness.owner, task.pendingConsent!.id, "approve", "Ada");
    expect(completed.status).toBe("completed");

    const reloaded = new ControlPlane({
      dataDir: harness.dataDir,
      now: () => harness.clock.now,
      handlerTransport: async () => ({ status: 500, contentType: "text/plain", headers: {}, body: "" }),
    });
    const owner = reloaded.authenticate(harness.ownerToken);
    const agent = reloaded.authenticate(harness.agentToken);
    expect(owner?.role).toBe("owner");
    expect(agent?.role).toBe("agent");
    const persisted = reloaded.getTask(owner!, completed.id);
    expect(persisted.status).toBe("completed");
    expect(persisted.receipts[0]?.bodyPreview).toContain("booking_1");
    expect(reloaded.listHandlers(owner!)).toHaveLength(1);
    expect(reloaded.listTasks(owner!)).toHaveLength(1);
    expect(reloaded.listAudit(owner!, 100).some((entry) => entry.action === "task.completed")).toBe(true);
  });

  it("fails a step when the handler returns an error status and records the failure", async () => {
    const harness = await setup({
      handlerTransport: async () => ({
        status: 500,
        contentType: "text/plain",
        headers: {},
        body: "upstream exploded token sk-1234567890abcdefghij",
      }),
    });
    await registerDefaultHandler(harness);
    const task = await harness.cp.startTask(harness.agent, {
      steps: [{ capabilityId: harness.formId, args: { name: "Ada", nights: 1 } }],
    });
    const failed = await harness.cp.decideConsent(harness.owner, task.pendingConsent!.id, "approve", "Ada");
    expect(failed.status).toBe("failed");
    expect(failed.steps[0]?.status).toBe("failed");
    expect(failed.error?.message).toMatch(/500/);
    expect(JSON.stringify(failed)).not.toContain("sk-1234567890abcdefghij");
  });
});
