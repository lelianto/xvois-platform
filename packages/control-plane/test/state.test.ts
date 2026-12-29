import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { XvoisError } from "@xvois/shared";
import { ControlPlane, type HandlerTransport } from "../src/index.js";
import { NOW, lowRiskCapability, removeTempDirs, setup, tempDir, type Harness } from "./harness.js";

afterEach(removeTempDirs);

// biome-ignore lint/suspicious/noExplicitAny: the old file had no schema.
type LegacyJson = Record<string, any>;

const args = { name: "Ada", nights: 2 };
const MASTER = "m".repeat(43);

function rows(dataDir: string): Array<{ collection: string; key: string; data: string }> {
  const db = new DatabaseSync(join(dataDir, "control-plane.db"), { readOnly: true });
  try {
    return db.prepare("SELECT collection, key, data FROM records ORDER BY seq").all() as never;
  } finally {
    db.close();
  }
}

/** Rebuilds the JSON file that version 0.2.0 wrote, including its plain signing secret. */
function writeLegacy(h: Harness, dataDir: string, change: (state: LegacyJson) => void = () => undefined): string {
  const state: LegacyJson = { version: 1, workspaces: {} };
  for (const name of ["tokens", "domains", "bundles", "handlers", "policies", "tasks", "consents", "quotes", "audit"]) state[name] = [];
  for (const row of rows(h.dataDir)) {
    const item = JSON.parse(row.data);
    if (row.collection === "workspaces") {
      state.workspaces[row.key] = { id: item.id, name: item.name, createdAt: item.createdAt, signingSecret: "legacy-secret" };
    } else {
      state[row.collection].push(item);
    }
  }
  state.bundles.reverse();
  for (const task of state.tasks) {
    delete task.requestedByTokenId;
    task.requestedBy = "owner";
  }
  for (const consent of state.consents) delete consent.binding;
  change(state);
  const text = JSON.stringify(state, null, 2);
  writeFileSync(join(dataDir, "control-plane.json"), text);
  return text;
}

describe("import of the JSON state", () => {
  it("imports once, keeps a backup, replaces the exposed secret, and asks again for unbound consents", async () => {
    const h = await setup();
    const task = await h.cp.startTask(h.agent, { steps: [{ capabilityId: h.formId, args }] });
    const dataDir = tempDir();
    const text = writeLegacy(h, dataDir);

    const cp = h.reopen({ dataDir });
    expect(readFileSync(join(dataDir, "control-plane.json.bak"), "utf8")).toBe(text);
    expect(existsSync(join(dataDir, "control-plane.json"))).toBe(false);
    const owner = cp.authenticate(h.ownerToken)!;
    expect(cp.listBundles(owner)).toEqual(h.cp.listBundles(h.owner));
    expect(cp.listHandlers(owner)).toEqual(h.cp.listHandlers(h.owner));
    expect(cp.getTask(owner, task.id)).toMatchObject({ status: "awaiting_consent", onBehalfOf: "owner" });
    expect(cp.getTask(owner, task.id).requestedBy).toBeUndefined();
    for (const name of ["control-plane.db", "control-plane-keys.json"]) {
      expect(readFileSync(join(dataDir, name), "latin1")).not.toContain("legacy-secret");
    }

    const pending = cp.getTask(owner, task.id).pendingConsent!.id;
    await expect(cp.decideConsent(owner, pending, "approve")).rejects.toMatchObject({ code: "CONFLICT" });
    expect(h.calls).toHaveLength(0);
    // A second start reads the database only.
    expect(
      h
        .reopen({ dataDir })
        .listAudit(owner)
        .filter((entry) => entry.action === "state.imported"),
    ).toHaveLength(1);
  });

  it("marks a task that the old version left between approval and result as unknown", async () => {
    const h = await setup();
    const task = await h.cp.startTask(h.agent, { steps: [{ capabilityId: h.formId, args }] });
    const dataDir = tempDir();
    writeLegacy(h, dataDir, (state) => {
      state.consents[0].status = "approved";
      delete state.tasks[0].pendingConsentId;
    });
    const seen = h.reopen({ dataDir }).getTask(h.owner, task.id);
    expect(seen).toMatchObject({ status: "outcome_unknown", error: { code: "OUTCOME_UNVERIFIED" } });
    expect(h.calls).toHaveLength(0);
  });

  it("changes nothing when the JSON is broken, and refuses a second, different JSON file", async () => {
    const dataDir = tempDir();
    const file = join(dataDir, "control-plane.json");
    writeFileSync(file, "{broken");
    expect(() => new ControlPlane({ dataDir })).toThrowError(/not valid JSON/);
    expect(readdirSync(dataDir)).toEqual(["control-plane.json"]);

    const h = await setup();
    writeFileSync(join(h.dataDir, "control-plane.json"), "{}");
    expect(() => h.reopen()).toThrowError(/hold data/);
    expect(existsSync(join(h.dataDir, "control-plane.json"))).toBe(true);
  });

  it("finishes the backup when the process stopped right after the import", async () => {
    const h = await setup();
    const dataDir = tempDir();
    const text = writeLegacy(h, dataDir);
    h.reopen({ dataDir });
    rmSync(join(dataDir, "control-plane.json.bak"));
    writeFileSync(join(dataDir, "control-plane.json"), text);
    expect(h.reopen({ dataDir }).countWorkspaces()).toBe(1);
    expect(existsSync(join(dataDir, "control-plane.json.bak"))).toBe(true);
  });
});

describe("signing keys", () => {
  it("restricts the key file, or derives stable keys from the environment without writing one", async () => {
    const h = await setup();
    if (process.platform !== "win32") {
      expect(statSync(join(h.dataDir, "control-plane-keys.json")).mode & 0o777).toBe(0o600);
      expect(statSync(join(h.dataDir, "control-plane.db")).mode & 0o777).toBe(0o600);
    }
    const env = { XVOIS_CONTROL_PLANE_MASTER_KEY: MASTER };
    const derived = await setup({ env });
    expect(readdirSync(derived.dataDir)).toEqual(["control-plane.db"]);
    expect(derived.reopen({ env }).listSigningKeys(derived.owner)).toEqual(derived.cp.listSigningKeys(derived.owner));
    expect(() => new ControlPlane({ dataDir: tempDir(), env: { XVOIS_CONTROL_PLANE_MASTER_KEY: "short" } })).toThrowError(
      /32 random bytes/,
    );
  });

  it("stops when the keys are gone instead of quietly making new ones, and records a replaced key", async () => {
    const h = await setup();
    rmSync(join(h.dataDir, "control-plane-keys.json"));
    expect(() => h.reopen()).toThrowError(/signing keys .* are missing/);
    const cp = h.reopen({ env: { XVOIS_CONTROL_PLANE_MASTER_KEY: MASTER } });
    expect(cp.listAudit(h.owner)[0]?.action).toBe("signing_key.changed");
  });
});

describe("two control planes on one data directory", () => {
  it("sees and keeps each other's changes", async () => {
    const h = await setup();
    const other = h.reopen();
    const step = { capabilityId: h.formId, args };
    const a = await h.cp.startTask(h.agent, { steps: [step], idempotencyKey: "same" });
    const b = await other.startTask(h.agent, { steps: [step], idempotencyKey: "same" });
    expect(b.id).toBe(a.id);
    const c = await other.startTask(h.agent, { steps: [step] });
    h.cp.setPolicy(h.owner, h.formId, { consentTtlSeconds: 60 });
    expect(
      new Set(
        h
          .reopen()
          .listTasks(h.owner)
          .map((task) => task.id),
      ),
    ).toEqual(new Set([a.id, c.id]));
    await other.decideConsent(h.owner, a.pendingConsent!.id, "deny");
    await expect(h.cp.decideConsent(h.owner, a.pendingConsent!.id, "approve")).rejects.toMatchObject({ code: "CONFLICT" });
    expect(h.calls).toHaveLength(0);
  });

  it("merges direct saves of different rows and refuses to overwrite the same row", async () => {
    const h = await setup();
    const task = await h.cp.startTask(h.agent, { steps: [{ capabilityId: h.formId, args }] });
    const other = h.reopen();
    // Code that edits `state` and calls `save()` itself, as `issueQuote` does.
    const direct = h.cp as unknown as { state: { tasks: Array<{ onBehalfOf?: string }>; audit: object[] }; save(): void };
    other.setPolicy(h.owner, h.formId, { consentTtlSeconds: 60 });
    direct.state.audit.push({ id: "audit_direct", workspaceId: h.owner.workspaceId, at: NOW, action: "direct", actor: "system" });
    direct.save();
    expect(h.cp.listActions(h.owner)[0]?.policy.consentTtlSeconds).toBe(60);
    expect(other.listAudit(h.owner).some((entry) => entry.action === "direct")).toBe(true);

    other.cancelTask(h.owner, task.id);
    direct.state.tasks[0]!.onBehalfOf = "stale";
    expect(() => direct.save()).toThrowError(expect.objectContaining({ code: "STORE_CONFLICT" }));
    expect(h.cp.getTask(h.owner, task.id)).toMatchObject({ status: "canceled" });
    expect(h.cp.getTask(h.owner, task.id).onBehalfOf).toBeUndefined();
  });

  it("saves nothing when a change fails halfway", async () => {
    const h = await setup();
    const before = rows(h.dataDir);
    const step = { capabilityId: h.formId, args };
    await expect(h.cp.startTask(h.agent, { steps: [step, { capabilityId: "missing" }] })).rejects.toMatchObject({
      code: "CAPABILITY_NOT_FOUND",
    });
    expect(rows(h.dataDir)).toEqual(before);
    expect(h.cp.listTasks(h.owner)).toEqual([]);
  });
});

describe("steps in flight", () => {
  /** A handler call that ends only when the test says so. */
  function heldTransport() {
    let arrived: () => void = () => undefined;
    let answer: () => void = () => undefined;
    const inFlight = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    const transport: HandlerTransport = () => {
      arrived();
      return new Promise((resolve) => {
        answer = () => resolve({ status: 200, contentType: "text/plain", headers: {}, body: "booked" });
      });
    };
    return { transport, inFlight, answer: () => answer() };
  }

  /** A low-risk task whose only step is waiting for the handler. */
  async function startHeld() {
    const held = heldTransport();
    const h = await setup({ handlerTransport: held.transport }, lowRiskCapability());
    h.cp.setPolicy(h.owner, h.formId, { requiresApproval: false });
    const finished = h.cp.startTask(h.agent, { steps: [{ capabilityId: h.formId, args }] });
    await held.inFlight;
    return { h, held, finished };
  }

  it("leaves a run alone while its process lives, and removes the lock afterwards", async () => {
    const { h, held, finished } = await startHeld();
    expect(h.reopen().listTasks(h.owner)[0]?.status).toBe("running");
    expect(h.reopen().listTasks(h.owner)[0]?.steps[0]).not.toHaveProperty("runId");
    held.answer();
    expect((await finished).status).toBe("completed");
    expect(readdirSync(h.dataDir).filter((name) => name.endsWith(".lock"))).toEqual([]);
  });

  it("settles a run without a lock once, and keeps an answer that still arrives as evidence", async () => {
    const { h, held, finished } = await startHeld();
    const db = new DatabaseSync(join(h.dataDir, "control-plane.db"));
    db.exec(`UPDATE records SET data = json_set(data, '$.steps[0].runId', 'run_gone') WHERE collection = 'tasks';
      UPDATE meta SET value = value + 1 WHERE key = 'revision'`);
    db.close();
    expect(h.reopen().listTasks(h.owner)[0]).toMatchObject({ status: "outcome_unknown", receipts: [] });

    held.answer();
    const task = await finished;
    expect(task.status).toBe("outcome_unknown");
    expect(task.receipts).toHaveLength(1);
    expect(h.cp.listAudit(h.owner)[0]?.action).toBe("step.late_result");
    expect(() => h.cp.cancelTask(h.owner, task.id)).toThrowError(/already outcome_unknown/);
  });

  it("keeps a task canceled when its running step still finishes", async () => {
    const { h, held, finished } = await startHeld();
    h.cp.cancelTask(h.owner, h.cp.listTasks(h.owner)[0]!.id);
    held.answer();
    const task = await finished;
    expect(task.status).toBe("canceled");
    expect(task.steps[0]?.status).toBe("succeeded");
    expect(task.receipts).toHaveLength(1);
  });
});

describe("handler timeouts", () => {
  const timeout = new XvoisError("FETCH_TIMEOUT", "Handler POST timed out after 100 ms.");
  const ok = { status: 200, contentType: "text/plain", headers: {}, body: "ok" };

  /** Runs a two-step task whose handler gives these answers in order. */
  async function run(answers: Array<Error | typeof ok>, maxAttempts = 1) {
    let calls = 0;
    const handlerTransport: HandlerTransport = async () => {
      const answer = answers[calls++] ?? ok;
      if (answer instanceof Error) throw answer;
      return answer;
    };
    const h = await setup({ handlerTransport }, lowRiskCapability());
    h.cp.setPolicy(h.owner, h.formId, { requiresApproval: false, maxAttempts });
    const step = { capabilityId: h.formId, args };
    const task = await h.cp.startTask(h.agent, { steps: [step, step] });
    return { h, task, calls: () => calls };
  }

  it("reports an unknown outcome and does not go on", async () => {
    const { h, task, calls } = await run([timeout]);
    expect(task).toMatchObject({ status: "outcome_unknown", receipts: [], error: { code: "OUTCOME_UNVERIFIED" } });
    expect(task.error?.message).toContain("did not answer in time");
    expect(task.error?.message).toContain(`${task.id}:0`);
    expect(task.steps.map((step) => step.status)).toEqual(["outcome_unknown", "pending"]);
    expect(h.reopen().getTask(h.owner, task.id).status).toBe("outcome_unknown");
    expect(calls()).toBe(1);
    expect(h.cp.listAudit(h.owner)[0]).toMatchObject({ action: "step.outcome_unknown", actor: "agent" });
  });

  it("stays unknown when a later attempt gets a clear error, because the first one may have worked", async () => {
    const refused = new XvoisError("FETCH_FAILED", "connect ECONNREFUSED");
    expect((await run([timeout, refused], 2)).task.status).toBe("outcome_unknown");
    expect((await run([timeout, { ...ok, status: 409 }], 2)).task.status).toBe("outcome_unknown");
  });

  it("succeeds when a later attempt is answered, and still fails on errors without a timeout", async () => {
    expect((await run([timeout, ok], 2)).task.status).toBe("completed");
    expect((await run([{ ...ok, status: 500 }])).task).toMatchObject({ status: "failed", error: { code: "ACTION_FAILED" } });
  });
});
