import { randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { XvoisError } from "@xvois/shared";

const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));
const DEFAULT_RESERVATION_TTL_MS = 10 * 60_000;

function sleepSync(milliseconds: number): void {
  Atomics.wait(SLEEP_BUFFER, 0, 0, milliseconds);
}

function withLedgerLock<T>(ledgerPath: string, action: () => T): T {
  const lockPath = `${ledgerPath}.lock`;
  mkdirSync(dirname(ledgerPath), { recursive: true });
  const deadline = Date.now() + 5000;
  let descriptor: number | undefined;
  while (descriptor === undefined) {
    try {
      descriptor = openSync(lockPath, "wx");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST" && code !== "EPERM" && code !== "EBUSY") throw error;
      try {
        const stats = statSync(lockPath);
        if (Date.now() - stats.mtimeMs > 10_000) unlinkSync(lockPath);
      } catch {
        // The lock vanished or cannot be inspected; retry below.
      }
      if (Date.now() >= deadline) {
        throw new XvoisError("BUDGET_LOCK_TIMEOUT", `Timed out waiting for budget ledger lock: ${lockPath}`);
      }
      sleepSync(5);
    }
  }
  try {
    return action();
  } finally {
    try {
      closeSync(descriptor);
    } catch {
      // Ignore close errors after the action has completed.
    }
    try {
      unlinkSync(lockPath);
    } catch {
      // Ignore cleanup errors when the lock was already removed.
    }
  }
}

export interface BudgetConfig {
  monthlyBudgetUsd: number;
  hardStopUsd: number;
  disabled: boolean;
  ledgerPath: string;
  /** Reservations older than this are ignored so a crashed process cannot lock the budget forever. */
  reservationTtlMs?: number;
}

export interface UsageRecord {
  month: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  at: string;
}

export interface UsageReservation {
  id: string;
  month: string;
  estimatedCostUsd: number;
  createdAt: string;
  expiresAt: string;
}

interface LedgerFile {
  records: UsageRecord[];
  reservations: UsageReservation[];
}

export interface ReservationResult {
  reservationId: string;
  estimatedCostUsd: number;
}

export function currentMonth(now: Date = new Date()): string {
  return now.toISOString().slice(0, 7);
}

export function budgetConfigFromEnv(env: NodeJS.ProcessEnv = process.env): BudgetConfig {
  const monthly = Number(env.AI_MONTHLY_BUDGET_USD ?? "50");
  const hardStop = Number(env.AI_HARD_STOP_USD ?? "40");
  return {
    monthlyBudgetUsd: Number.isFinite(monthly) && monthly > 0 ? monthly : 50,
    hardStopUsd: Number.isFinite(hardStop) && hardStop > 0 ? hardStop : 40,
    disabled: (env.AI_DISABLED ?? "false").toLowerCase() === "true",
    ledgerPath: env.XVOIS_AI_LEDGER ?? ".xvois-data/ai-usage.json",
  };
}

function isReservation(value: unknown): value is UsageReservation {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === "string" &&
    typeof record.month === "string" &&
    typeof record.estimatedCostUsd === "number" &&
    Number.isFinite(record.estimatedCostUsd) &&
    typeof record.expiresAt === "string" &&
    Number.isFinite(Date.parse(record.expiresAt))
  );
}

/** What a provider needs to stay inside a budget. `reserve` throws when a call is not allowed. */
export interface SpendLedger {
  reserve(estimatedCostUsd: number): ReservationResult | Promise<ReservationResult>;
  settleReservation(reservationId: string, usage: Omit<UsageRecord, "month" | "at">): unknown;
  releaseReservation(reservationId: string): unknown;
}

/** Application-level spend meter and kill switch for AI calls. */
export class BudgetLedger implements SpendLedger {
  private readonly config: BudgetConfig;

  constructor(config: BudgetConfig) {
    this.config = config;
  }

  get disabled(): boolean {
    return this.config.disabled;
  }

  private readLedger(nowMs: number = Date.now()): LedgerFile {
    try {
      const raw = readFileSync(this.config.ledgerPath, "utf8");
      const parsed = JSON.parse(raw) as { records?: unknown; reservations?: unknown };
      const records = Array.isArray(parsed.records) ? (parsed.records as UsageRecord[]) : [];
      const reservations = Array.isArray(parsed.reservations)
        ? (parsed.reservations as unknown[]).filter(isReservation).filter((item) => Date.parse(item.expiresAt) > nowMs)
        : [];
      return { records, reservations };
    } catch {
      return { records: [], reservations: [] };
    }
  }

  private writeLedger(ledger: LedgerFile): void {
    const temporaryPath = `${this.config.ledgerPath}.${process.pid}.${Date.now()}.tmp`;
    try {
      writeFileSync(temporaryPath, JSON.stringify(ledger, null, 2), "utf8");
      renameSync(temporaryPath, this.config.ledgerPath);
    } catch (error) {
      try {
        unlinkSync(temporaryPath);
      } catch {
        // Ignore cleanup errors when the temporary file was never created.
      }
      throw error;
    }
  }

  private totalsFor(ledger: LedgerFile, month: string): { spent: number; reserved: number } {
    const spent = ledger.records.filter((record) => record.month === month).reduce((total, record) => total + record.costUsd, 0);
    const reserved = ledger.reservations
      .filter((reservation) => reservation.month === month)
      .reduce((total, reservation) => total + reservation.estimatedCostUsd, 0);
    return { spent, reserved };
  }

  spentThisMonth(month: string = currentMonth()): number {
    return this.readLedger()
      .records.filter((record) => record.month === month)
      .reduce((total, record) => total + record.costUsd, 0);
  }

  /** Actual spend plus active reservations for the given moment. */
  committedThisMonth(now: Date = new Date()): number {
    const ledger = this.readLedger(now.getTime());
    const totals = this.totalsFor(ledger, currentMonth(now));
    return totals.spent + totals.reserved;
  }

  remainingUsd(now: Date = new Date()): number {
    return Math.max(0, this.config.hardStopUsd - this.committedThisMonth(now));
  }

  private assertBudget(spent: number, reserved: number, estimatedCostUsd: number): void {
    const projected = spent + reserved + estimatedCostUsd;
    if (spent >= this.config.hardStopUsd || projected > this.config.hardStopUsd || projected > this.config.monthlyBudgetUsd) {
      throw new XvoisError("AI_BUDGET_EXCEEDED", `AI budget stop reached (spent $${spent.toFixed(4)}).`, {
        spentUsd: spent,
        reservedUsd: reserved,
        estimatedCostUsd,
        hardStopUsd: this.config.hardStopUsd,
      });
    }
  }

  private assertEnabled(): void {
    if (this.config.disabled) {
      throw new XvoisError("AI_DISABLED", "AI calls are disabled by the AI_DISABLED kill switch.");
    }
  }

  /** Throws before a model call when the kill switch is on or the hard stop is reached. */
  assertCanSpend(estimatedCostUsd: number, now: Date = new Date()): void {
    this.assertEnabled();
    const totals = this.totalsFor(this.readLedger(now.getTime()), currentMonth(now));
    this.assertBudget(totals.spent, totals.reserved, estimatedCostUsd);
  }

  /**
   * Atomically reserves estimated spend under the ledger lock so concurrent processes
   * cannot both pass the budget check and then overspend.
   */
  reserve(estimatedCostUsd: number, now: Date = new Date()): ReservationResult {
    this.assertEnabled();
    if (!Number.isFinite(estimatedCostUsd) || estimatedCostUsd < 0) {
      throw new XvoisError("CONFIG_ERROR", "Estimated cost must be a finite non-negative number.");
    }
    return withLedgerLock(this.config.ledgerPath, () => {
      const nowMs = now.getTime();
      const ledger = this.readLedger(nowMs);
      const month = currentMonth(now);
      const totals = this.totalsFor(ledger, month);
      this.assertBudget(totals.spent, totals.reserved, estimatedCostUsd);
      const ttl = this.config.reservationTtlMs ?? DEFAULT_RESERVATION_TTL_MS;
      const reservation: UsageReservation = {
        id: randomUUID(),
        month,
        estimatedCostUsd,
        createdAt: now.toISOString(),
        expiresAt: new Date(nowMs + ttl).toISOString(),
      };
      ledger.reservations.push(reservation);
      this.writeLedger(ledger);
      return { reservationId: reservation.id, estimatedCostUsd };
    });
  }

  /** Replaces a reservation with the actual cost and records it as spend. */
  settleReservation(reservationId: string, usage: Omit<UsageRecord, "month" | "at">, now: Date = new Date()): boolean {
    return withLedgerLock(this.config.ledgerPath, () => {
      const ledger = this.readLedger(now.getTime());
      ledger.reservations = ledger.reservations.filter((reservation) => reservation.id !== reservationId);
      ledger.records.push({ ...usage, month: currentMonth(now), at: now.toISOString() });
      this.writeLedger(ledger);
      return true;
    });
  }

  /** Releases a reservation when the model call failed before producing usage. */
  releaseReservation(reservationId: string, now: Date = new Date()): boolean {
    return withLedgerLock(this.config.ledgerPath, () => {
      const ledger = this.readLedger(now.getTime());
      const before = ledger.reservations.length;
      ledger.reservations = ledger.reservations.filter((reservation) => reservation.id !== reservationId);
      if (ledger.reservations.length === before) return false;
      this.writeLedger(ledger);
      return true;
    });
  }

  record(usage: Omit<UsageRecord, "month" | "at">, now: Date = new Date()): void {
    withLedgerLock(this.config.ledgerPath, () => {
      const ledger = this.readLedger(now.getTime());
      ledger.records.push({ ...usage, month: currentMonth(now), at: now.toISOString() });
      this.writeLedger(ledger);
    });
  }
}
