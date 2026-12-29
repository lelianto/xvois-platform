import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BudgetLedger, estimateCostUsd, selectModelForTask } from "../src/index.js";

const dirs: string[] = [];
function tempLedgerPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "xvois-budget-"));
  dirs.push(dir);
  return join(dir, "usage.json");
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
});

describe("BudgetLedger", () => {
  it("stops calls when disabled", () => {
    const ledger = new BudgetLedger({ monthlyBudgetUsd: 50, hardStopUsd: 40, disabled: true, ledgerPath: tempLedgerPath() });
    expect(() => ledger.assertCanSpend(0.01)).toThrowError(/disabled/i);
  });

  it("stops calls at the hard stop", () => {
    const ledger = new BudgetLedger({ monthlyBudgetUsd: 50, hardStopUsd: 1, disabled: false, ledgerPath: tempLedgerPath() });
    ledger.record({ model: "gemini-3.8-flash", inputTokens: 1, outputTokens: 1, costUsd: 1 });
    expect(() => ledger.assertCanSpend(0.01)).toThrowError(/budget stop/i);
  });

  it("rejects a call whose estimate would cross the hard stop before it is reached", () => {
    const ledger = new BudgetLedger({ monthlyBudgetUsd: 50, hardStopUsd: 1, disabled: false, ledgerPath: tempLedgerPath() });
    ledger.record({ model: "gemini-3.8-flash", inputTokens: 1, outputTokens: 1, costUsd: 0.99 });
    expect(() => ledger.assertCanSpend(0.02)).toThrowError(/budget stop/i);
  });

  it("persists records through an atomic write", () => {
    const path = tempLedgerPath();
    const ledger = new BudgetLedger({ monthlyBudgetUsd: 50, hardStopUsd: 40, disabled: false, ledgerPath: path });
    ledger.record({ model: "gemini-3.8-flash", inputTokens: 100, outputTokens: 50, costUsd: 0.1 });
    ledger.record({ model: "gemini-3.8-flash", inputTokens: 100, outputTokens: 50, costUsd: 0.2 });
    const reloaded = new BudgetLedger({ monthlyBudgetUsd: 50, hardStopUsd: 40, disabled: false, ledgerPath: path });
    expect(reloaded.spentThisMonth()).toBeCloseTo(0.3);
  });

  it("tracks spend and estimates cost", () => {
    const ledger = new BudgetLedger({ monthlyBudgetUsd: 50, hardStopUsd: 40, disabled: false, ledgerPath: tempLedgerPath() });
    ledger.record({ model: "gemini-3.8-flash", inputTokens: 1000, outputTokens: 1000, costUsd: 0.5 });
    expect(ledger.spentThisMonth()).toBeCloseTo(0.5);
    expect(ledger.remainingUsd()).toBeCloseTo(39.5);
    expect(estimateCostUsd("gemini-3.8-flash", { inputTokens: 1_000_000, outputTokens: 0 })).toBeCloseTo(1.5);
    expect(selectModelForTask("extraction").id).toBe("gemini-3.5-flash-lite");
  });
});

describe("BudgetLedger reservations", () => {
  it("reserves estimated spend so concurrent callers cannot cross the hard stop", () => {
    const ledger = new BudgetLedger({ monthlyBudgetUsd: 50, hardStopUsd: 1, disabled: false, ledgerPath: tempLedgerPath() });
    const first = ledger.reserve(0.6);
    expect(first.reservationId).toBeTruthy();
    expect(ledger.remainingUsd()).toBeCloseTo(0.4);
    expect(() => ledger.reserve(0.5)).toThrowError(/budget stop/i);
    ledger.releaseReservation(first.reservationId);
    expect(ledger.remainingUsd()).toBeCloseTo(1);
  });

  it("settles a reservation with the actual cost and releases it on failure", () => {
    const ledger = new BudgetLedger({ monthlyBudgetUsd: 50, hardStopUsd: 1, disabled: false, ledgerPath: tempLedgerPath() });
    const first = ledger.reserve(0.6);
    const settled = ledger.settleReservation(first.reservationId, {
      model: "gemini-3.8-flash",
      inputTokens: 100,
      outputTokens: 50,
      costUsd: 0.2,
    });
    expect(settled).toBe(true);
    expect(ledger.spentThisMonth()).toBeCloseTo(0.2);
    expect(ledger.remainingUsd()).toBeCloseTo(0.8);
    expect(
      ledger.settleReservation(first.reservationId, { model: "gemini-3.8-flash", inputTokens: 1, outputTokens: 1, costUsd: 0.1 }),
    ).toBe(true);
    expect(ledger.spentThisMonth()).toBeCloseTo(0.3);

    const second = ledger.reserve(0.5);
    expect(ledger.releaseReservation(second.reservationId)).toBe(true);
    expect(ledger.releaseReservation(second.reservationId)).toBe(false);
    expect(ledger.remainingUsd()).toBeCloseTo(0.7);
  });

  it("ignores expired reservations and persists them across instances", () => {
    const path = tempLedgerPath();
    const now = new Date("2026-01-01T00:00:00.000Z");
    const ledger = new BudgetLedger({ monthlyBudgetUsd: 50, hardStopUsd: 1, disabled: false, ledgerPath: path, reservationTtlMs: 1000 });
    const reservation = ledger.reserve(0.6, now);
    const reloaded = new BudgetLedger({ monthlyBudgetUsd: 50, hardStopUsd: 1, disabled: false, ledgerPath: path, reservationTtlMs: 1000 });
    expect(reloaded.remainingUsd(now)).toBeCloseTo(0.4);
    expect(reloaded.remainingUsd(new Date(now.getTime() + 2000))).toBeCloseTo(1);
    expect(reloaded.reserve(0.6, new Date(now.getTime() + 2000)).reservationId).toBeTruthy();
    expect(reloaded.releaseReservation(reservation.reservationId)).toBe(false);
  });

  it("stops reservations when the kill switch is on", () => {
    const ledger = new BudgetLedger({ monthlyBudgetUsd: 50, hardStopUsd: 40, disabled: true, ledgerPath: tempLedgerPath() });
    expect(() => ledger.reserve(0.01)).toThrowError(/disabled/i);
  });

  it("serializes reservations across processes so only the budget allows one caller through", async () => {
    const ledgerPath = tempLedgerPath();
    const childScript = [
      'import { BudgetLedger } from "./packages/ai/src/index.ts";',
      "const ledger = new BudgetLedger({ monthlyBudgetUsd: 100, hardStopUsd: 0.25, disabled: false, ledgerPath: process.env.LEDGER_PATH });",
      'try { ledger.reserve(0.1); console.log("RESERVED"); } catch (error) { console.log("DENIED:" + error.code); }',
    ].join("\n");
    const processes = 4;
    const outputs = await Promise.all(
      Array.from({ length: processes }, () => {
        return new Promise<string>((resolveProcess, rejectProcess) => {
          const child = spawn(process.execPath, ["--import", "tsx", "--eval", childScript], {
            cwd: process.cwd(),
            env: { ...process.env, LEDGER_PATH: ledgerPath },
            stdio: ["ignore", "pipe", "pipe"],
          });
          let stdout = "";
          let stderr = "";
          child.stdout?.on("data", (chunk: Buffer) => {
            stdout += chunk.toString();
          });
          child.stderr?.on("data", (chunk: Buffer) => {
            stderr += chunk.toString();
          });
          child.on("error", rejectProcess);
          child.on("close", (code) => {
            if (code === 0) resolveProcess(stdout.trim());
            else rejectProcess(new Error(`Child exited with ${code}: ${stderr}`));
          });
        });
      }),
    );
    expect(outputs.filter((line) => line === "RESERVED")).toHaveLength(2);
    expect(outputs.filter((line) => line.startsWith("DENIED:AI_BUDGET_EXCEEDED"))).toHaveLength(2);
    const ledger = new BudgetLedger({ monthlyBudgetUsd: 100, hardStopUsd: 0.25, disabled: false, ledgerPath });
    expect(ledger.remainingUsd()).toBeCloseTo(0.05);
  }, 15000);
});

describe("BudgetLedger concurrency", () => {
  it("does not lose records when multiple processes write concurrently", async () => {
    const ledgerPath = tempLedgerPath();
    const childScript = [
      'import { BudgetLedger } from "./packages/ai/src/index.ts";',
      "const ledger = new BudgetLedger({ monthlyBudgetUsd: 100, hardStopUsd: 90, disabled: false, ledgerPath: process.env.LEDGER_PATH });",
      "const count = Number(process.env.LEDGER_COUNT);",
      'for (let i = 0; i < count; i += 1) ledger.record({ model: "gemini-3.8-flash", inputTokens: 1, outputTokens: 1, costUsd: 0.01 });',
    ].join("\n");
    const count = 30;
    const processes = 4;
    await Promise.all(
      Array.from({ length: processes }, () => {
        return new Promise<void>((resolveProcess, rejectProcess) => {
          const child = spawn(process.execPath, ["--import", "tsx", "--eval", childScript], {
            cwd: process.cwd(),
            env: { ...process.env, LEDGER_PATH: ledgerPath, LEDGER_COUNT: String(count) },
            stdio: ["ignore", "ignore", "pipe"],
          });
          let stderr = "";
          child.stderr?.on("data", (chunk: Buffer) => {
            stderr += chunk.toString();
          });
          child.on("error", rejectProcess);
          child.on("close", (code) => {
            if (code === 0) resolveProcess();
            else rejectProcess(new Error(`Child exited with ${code}: ${stderr}`));
          });
        });
      }),
    );
    const ledger = new BudgetLedger({ monthlyBudgetUsd: 100, hardStopUsd: 90, disabled: false, ledgerPath });
    expect(ledger.spentThisMonth()).toBeCloseTo(processes * count * 0.01, 2);
  }, 15000);
});
