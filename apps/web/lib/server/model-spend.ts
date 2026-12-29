import { randomUUID } from "node:crypto";
import type { SpendLedger } from "@xvois/ai";
import { XvoisError } from "@xvois/shared";
import type { Store } from "@xvois/store";

const SPEND = "model_spend";
/** Longer than a call can take. After it, the money of a server that crashed is free again. */
const RESERVED_MS = 10 * 60_000;

type Month = { spentUsd: number; calls: number; reserved: Record<string, { usd: number; until: number }> };

export interface StoreLedgerOptions {
  store: Store;
  budgetUsd: number;
  disabled: boolean;
  /** Gives a budget of its own. Without it, callers share the budget of the agents. */
  name?: string;
  /** UTC. A daily budget also counts the money of a server that crashed as spent, because it must never be passed. */
  period?: "month" | "day";
  now?: () => number;
}

/** A limit counted for all servers together. One document per period, named `2026-12` or `live-2026-12-28`. */
export function createStoreLedger(options: StoreLedgerOptions): SpendLedger {
  const { store, budgetUsd, name, period = "month" } = options;
  const now = options.now ?? Date.now;
  const today = () => `${name ? `${name}-` : ""}${new Date(now()).toISOString().slice(0, period === "day" ? 10 : 7)}`;
  /** A call that ends after midnight is still paid from the day that reserved its money. */
  const periodOf = (reservationId: string) => reservationId.slice(0, reservationId.indexOf("/"));

  function change(id: string, update: (month: Month) => void): Promise<void> {
    return store.transaction(async (tx) => {
      const at = now();
      const month = (await tx.get<Month>(SPEND, id)) ?? { spentUsd: 0, calls: 0, reserved: {} };
      const next: Month = { ...month, reserved: {} };
      for (const [key, reservation] of Object.entries(month.reserved)) {
        if (reservation.until > at) next.reserved[key] = reservation;
        else if (period === "day") next.spentUsd += reservation.usd;
      }
      update(next);
      tx.set(SPEND, id, next);
    });
  }

  return {
    async reserve(estimatedCostUsd) {
      if (options.disabled) throw new XvoisError("AI_DISABLED", "AI calls are disabled by the AI_DISABLED kill switch.");
      const id = today();
      const reservationId = `${id}/${randomUUID()}`;
      await change(id, (month) => {
        const waiting = Object.values(month.reserved).reduce((sum, { usd }) => sum + usd, 0);
        if (month.spentUsd >= budgetUsd || month.spentUsd + waiting + estimatedCostUsd > budgetUsd) {
          throw new XvoisError("AI_BUDGET_EXCEEDED", `The model budget of this ${period} is used up ($${month.spentUsd.toFixed(4)}).`);
        }
        month.reserved[reservationId] = { usd: estimatedCostUsd, until: now() + RESERVED_MS };
      });
      return { reservationId, estimatedCostUsd };
    },
    settleReservation: (reservationId, { costUsd }) =>
      change(periodOf(reservationId), (month) => {
        delete month.reserved[reservationId];
        month.spentUsd += costUsd;
        month.calls += 1;
      }),
    releaseReservation: (reservationId) =>
      change(periodOf(reservationId), (month) => {
        delete month.reserved[reservationId];
      }),
  };
}
