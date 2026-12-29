import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { verifyCompact } from "@xvois/trust";
import { hashHandler, type ControlPlane, type HandlerTransport, type RegisterHandlerInput } from "../src/index.js";
import { formCapability, bundleFiles, lowRiskCapability, removeTempDirs, setup } from "./harness.js";

afterEach(removeTempDirs);

const args = { name: "Ada", nights: 2 };

/** Every byte the control plane wrote, except the key file and the backup of the old state. */
function stateBytes(dataDir: string): string {
  return readdirSync(dataDir)
    .filter((name) => !name.includes("keys") && statSync(join(dataDir, name)).isFile())
    .map((name) => readFileSync(join(dataDir, name), "latin1"))
    .join("\n");
}

describe("defects found in the plan review", () => {
  it("does not call a handler URL that changed after consent was requested", async () => {
    const h = await setup();
    const task = await h.cp.startTask(h.agent, { steps: [{ capabilityId: h.formId, args }] });
    h.cp.registerHandler(h.owner, { capabilityId: h.formId, url: "https://hotel.example/changed", owner: "Ada" });

    await expect(h.cp.decideConsent(h.owner, task.pendingConsent!.id, "approve")).rejects.toMatchObject({ code: "CONFLICT" });
    expect(h.calls).toHaveLength(0);
  });

  it("does not run a capability that changed in a newer bundle under the old handler approval", async () => {
    const h = await setup();
    const task = await h.cp.startTask(h.agent, { steps: [{ capabilityId: h.formId, args }] });
    h.cp.installBundle(h.owner, bundleFiles([formCapability({ description: "Now also charges a deposit." })]));

    await expect(h.cp.decideConsent(h.owner, task.pendingConsent!.id, "approve")).rejects.toMatchObject({ code: "OWNER_APPROVAL_INVALID" });
    await expect(h.cp.startTask(h.agent, { steps: [{ capabilityId: h.formId, args }] })).rejects.toMatchObject({
      code: "OWNER_APPROVAL_INVALID",
    });
    expect(h.calls).toHaveLength(0);
  });

  it("sends the approved consent token to the handler", async () => {
    const h = await setup();
    const task = await h.cp.startTask(h.agent, { steps: [{ capabilityId: h.formId, args }] });
    await h.cp.decideConsent(h.owner, task.pendingConsent!.id, "approve");
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.headers["x-xvois-consent"]).toBeTruthy();
    expect(h.calls[0]?.headers["x-xvois-consent"]).toBe(h.cp.getConsent(h.owner, task.pendingConsent!.id).token);
  });

  it("never lets an agent write the audit actor", async () => {
    const h = await setup();
    const task = await h.cp.startTask(h.agent, { steps: [{ capabilityId: h.formId, args }], requestedBy: "owner" });
    const entries = h.cp.listAudit(h.owner).filter((entry) => entry.taskId === task.id);
    expect(entries.map((entry) => entry.action).sort()).toEqual(["consent.requested", "task.created"]);
    expect(entries.map((entry) => entry.actor)).toEqual(["agent", "agent"]);
  });

  it("does not leave an approved task at awaiting_consent when the process dies during the step", async () => {
    // The first instance is held in the middle of the step while a second one reads the state.
    let answer: () => void = () => undefined;
    let reached: () => void = () => undefined;
    const inFlight = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const h = await setup({
      handlerTransport: () => {
        reached();
        return new Promise((resolve) => {
          answer = () => resolve({ status: 200, contentType: "text/plain", headers: {}, body: "ok" });
        });
      },
    });
    const task = await h.cp.startTask(h.agent, { steps: [{ capabilityId: h.formId, args }] });
    const finished = h.cp.decideConsent(h.owner, task.pendingConsent!.id, "approve");
    await inFlight;
    const seen = h.reopen().getTask(h.owner, task.id);
    expect(seen.status).not.toBe("awaiting_consent");
    expect(seen.steps[0]?.status).toBe("running");
    answer();
    await finished;
  });

  it("keeps signing secrets out of the state files", async () => {
    const h = await setup();
    expect(stateBytes(h.dataDir)).not.toContain("signingSecret");
  });
});

describe("bound consent", () => {
  const handler = (h: { formId: string }, extra: Partial<RegisterHandlerInput> = {}): RegisterHandlerInput => ({
    capabilityId: h.formId,
    url: "https://hotel.example/book",
    owner: "Ada",
    ...extra,
  });

  it.each([
    ["URL", "handler", (h) => h.cp.registerHandler(h.owner, handler(h, { url: "https://hotel.example/other" }))],
    ["method", "handler", (h) => h.cp.registerHandler(h.owner, handler(h, { method: "PUT" }))],
    ["header", "handler", (h) => h.cp.registerHandler(h.owner, handler(h, { headers: { "X-Tenant": "b" } }))],
    ["credential name", "handler", (h) => h.cp.registerHandler(h.owner, handler(h, { authEnv: "OTHER_KEY" }))],
    ["policy", "policy", (h) => h.cp.setPolicy(h.owner, h.formId, { maxAttempts: 3 })],
    [
      "capability, approved again",
      "capability",
      (h) => {
        h.cp.installBundle(h.owner, bundleFiles([formCapability({ description: "Changed." })]));
        h.cp.registerHandler(h.owner, handler(h));
      },
    ],
  ] as Array<[string, string, (h: Awaited<ReturnType<typeof setup>>) => unknown]>)(
    "cancels the consent and asks again when the %s changes",
    async (_name, part, change) => {
      const h = await setup({ env: { OTHER_KEY: "x" } });
      const task = await h.cp.startTask(h.agent, { steps: [{ capabilityId: h.formId, args }] });
      const first = task.pendingConsent!;
      change(h);

      await expect(h.cp.decideConsent(h.owner, first.id, "approve")).rejects.toMatchObject({
        code: "CONFLICT",
        message: expect.stringContaining(part),
      });
      expect(h.calls).toHaveLength(0);
      const canceled = h.cp.getConsent(h.owner, first.id);
      expect(canceled).toMatchObject({ status: "canceled", cancelReason: expect.stringContaining(part) });
      expect(canceled.token).toBeUndefined();

      const again = h.cp.getTask(h.owner, task.id);
      expect(again.status).toBe("awaiting_consent");
      expect(again.pendingConsent?.id).not.toBe(first.id);
      expect((await h.cp.decideConsent(h.owner, again.pendingConsent!.id, "approve")).status).toBe("completed");
      expect(h.calls).toHaveLength(1);
    },
  );

  it("keeps a consent when the same handler is registered again or a secret header is rotated", async () => {
    const h = await setup();
    h.cp.registerHandler(h.owner, handler(h, { headers: { "X-Api-Key": "first" } }));
    const task = await h.cp.startTask(h.agent, { steps: [{ capabilityId: h.formId, args }] });
    const record = h.cp.registerHandler(h.owner, handler(h, { headers: { "x-api-key": "second" } }));
    expect((await h.cp.decideConsent(h.owner, task.pendingConsent!.id, "approve")).status).toBe("completed");
    expect(h.calls[0]?.headers["x-api-key"]).toBe("second");
    expect(hashHandler(record)).toBe(hashHandler({ ...record, headers: { "x-api-key": "third" } }));
  });

  it("checks the owner approval before a step that needs no consent, also when it changed during the task", async () => {
    let cp: ControlPlane | undefined;
    let owner: Parameters<ControlPlane["installBundle"]>[0] | undefined;
    let calls = 0;
    const handlerTransport: HandlerTransport = async () => {
      calls += 1;
      const changed = { ...lowRiskCapability(), description: "Changed while step 1 ran." };
      cp?.installBundle(owner!, bundleFiles([changed]));
      return { status: 200, contentType: "text/plain", headers: {}, body: "ok" };
    };
    const h = await setup({ handlerTransport }, lowRiskCapability());
    ({ cp, owner } = h);
    h.cp.setPolicy(h.owner, h.formId, { requiresApproval: false });
    const step = { capabilityId: h.formId, args };
    const task = await h.cp.startTask(h.agent, { steps: [step, step] });
    expect(calls).toBe(1);
    expect(task).toMatchObject({ status: "failed", error: { code: "OWNER_APPROVAL_INVALID" } });
    expect(task.steps.map((item) => item.status)).toEqual(["succeeded", "failed"]);
    expect(h.cp.listActions(h.owner)[0]?.ownerApproved).toBe(false);
  });

  it("reserves its own headers and its own master key name", async () => {
    const h = await setup();
    for (const extra of [
      { headers: { "X-XVOIS-Consent": "forged" } },
      { authHeader: "x-xvois-consent" },
      { authEnv: "XVOIS_CONTROL_PLANE_MASTER_KEY" },
    ]) {
      expect(() => h.cp.registerHandler(h.owner, handler(h, extra))).toThrowError(/reserved|master key/);
    }
  });

  it("sends no consent header when the policy needs no consent", async () => {
    const h = await setup({}, lowRiskCapability());
    h.cp.setPolicy(h.owner, h.formId, { requiresApproval: false });
    const task = await h.cp.startTask(h.agent, { steps: [{ capabilityId: h.formId, args }] });
    expect(h.calls[0]?.headers).not.toHaveProperty("x-xvois-consent");
    expect(task.receipts[0]).not.toHaveProperty("consentToken");
    expect(task.receipts[0]?.token).toBeTruthy();
  });
});

describe("signed receipts and authenticated actors", () => {
  it("binds the receipt to the consent token, and lets a third party check both with the public key", async () => {
    const h = await setup();
    const task = await h.cp.startTask(h.agent, { steps: [{ capabilityId: h.formId, args }] });
    const done = await h.cp.decideConsent(h.owner, task.pendingConsent!.id, "approve");
    const [key] = h.cp.listSigningKeys(h.agent);
    const receipt = done.receipts[0]!;
    const consent = verifyCompact(receipt.consentToken, key!.publicKey);
    const signed = verifyCompact(receipt.token, key!.publicKey);
    expect(consent.valid && consent.payload).toMatchObject({
      typ: "xvois-action-consent",
      keyId: key!.keyId,
      actor: "owner",
      url: "https://hotel.example/book",
      idempotencyKey: `${task.id}:0`,
      argsHash: task.pendingConsent!.argsHash,
      // Ten seconds for one attempt, plus one minute.
      expiresAt: "2026-01-01T00:01:10.000Z",
    });
    expect(signed.valid && signed.payload).toMatchObject({
      typ: "xvois-action-receipt",
      receiptId: receipt.id,
      bodySha256: receipt.bodySha256,
      consentId: task.pendingConsent!.id,
    });
  });

  it("keeps what the caller says apart from who the caller is", async () => {
    const h = await setup();
    const task = await h.cp.startTask(h.agent, { steps: [{ capabilityId: h.formId, args }], onBehalfOf: "owner" });
    expect(task).toMatchObject({ requestedBy: "agent", requestedByTokenId: h.agent.tokenId, onBehalfOf: "owner" });
    expect(task.pendingConsent?.summary).toMatchObject({ requestedBy: "agent", onBehalfOf: "owner" });
    await h.cp.decideConsent(h.owner, task.pendingConsent!.id, "approve", "Ada");
    expect(h.cp.getConsent(h.owner, task.pendingConsent!.id)).toMatchObject({
      decidedBy: "owner",
      decidedByTokenId: h.owner.tokenId,
      onBehalfOf: "Ada",
    });
    const audit = h.cp.listAudit(h.owner).filter((entry) => entry.taskId === task.id);
    expect(new Set(audit.map((entry) => entry.actor))).toEqual(new Set(["agent", "owner"]));
    expect(audit.find((entry) => entry.action === "consent.approved")).toMatchObject({
      actor: "owner",
      actorTokenId: h.owner.tokenId,
      onBehalfOf: "Ada",
    });
  });
});
