import { createHash } from "node:crypto";
import { createProviderFromEnv, MODEL_REGISTRY } from "@xvois/ai";
import { createExcerptSelector, type ExcerptSelector } from "@xvois/runtime";
import { XvoisError } from "@xvois/shared";
import type { Store } from "@xvois/store";
import { logError } from "./log";
import { createStoreLedger } from "./model-spend";

export interface GuardedSelectorOptions {
  select: ExcerptSelector;
  /** Questions per seller per day that may reach the model, so one seller cannot use up the budget of all. */
  dailyPerSeller?: number;
  /** After a failure the model is left alone for this long, and callers do not wait for it. */
  pauseMs?: number;
  now?: () => number;
  onError?: (error: unknown) => void;
}

const DAY_MS = 86_400_000;
const MAX_REMEMBERED = 500;

/** Adds limits and a memory to a selector. A refused or failed call throws, and the caller answers without the model. */
export function createGuardedSelector(options: GuardedSelectorOptions): (seller: string) => ExcerptSelector {
  const { select, dailyPerSeller = 200, pauseMs = 5 * 60_000 } = options;
  const now = options.now ?? Date.now;
  const onError = options.onError ?? ((error: unknown) => logError("agent model failed", error));
  const remembered = new Map<string, Awaited<ReturnType<ExcerptSelector>>>();
  let day = -1;
  let counts = new Map<string, number>();
  let pausedUntil = 0;

  return (seller) => async (input) => {
    // The excerpts are part of the key, so a changed page never gets an old choice.
    const key = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    const earlier = remembered.get(key);
    if (earlier) return earlier;

    if (now() < pausedUntil) throw new XvoisError("AI_PROVIDER_ERROR", "The model is paused after a failure.");
    const today = Math.floor(now() / DAY_MS);
    if (today !== day) {
      day = today;
      counts = new Map();
    }
    const count = counts.get(seller) ?? 0;
    if (count >= dailyPerSeller) throw new XvoisError("RATE_LIMITED", "This seller's model questions for today are used up.");
    counts.set(seller, count + 1);

    try {
      const result = await select(input);
      remembered.set(key, result);
      const oldest = remembered.keys().next().value;
      if (remembered.size > MAX_REMEMBERED && oldest !== undefined) remembered.delete(oldest);
      return result;
    } catch (error) {
      pausedUntil = now() + pauseMs;
      onError(error);
      throw error;
    }
  };
}

const CHEAPEST: Record<string, string> = { deepseek: "deepseek-flash", gemini: "gemini-3.5-flash-lite" };

/** Off unless `XVOIS_AGENT_MODEL=true`, because every free-form question then costs money. The store holds the monthly spend. */
export function agentModelFromEnv(env: NodeJS.ProcessEnv, store: Store): ((seller: string) => ExcerptSelector) | undefined {
  if (env.XVOIS_AGENT_MODEL !== "true") return undefined;
  const wanted = Number(env.XVOIS_AGENT_MODEL_BUDGET_USD || "5");
  const budget = Number.isFinite(wanted) && wanted > 0 ? wanted : 5;
  const ledger = createStoreLedger({ store, budgetUsd: budget, disabled: env.AI_DISABLED?.toLowerCase() === "true" });
  // Picking numbers is easy work, so the cheapest model does it, whatever the other tools use.
  const found = createProviderFromEnv({ env, ledger });
  const model = env.XVOIS_AGENT_MODEL_NAME || (found && CHEAPEST[found.name]);
  const provider = createProviderFromEnv({ env, ledger, ...(model ? { model } : {}) });
  if (!provider) {
    logError("XVOIS_AGENT_MODEL is on, but no model key is set. Agents answer without a model.");
    return undefined;
  }
  if (!MODEL_REGISTRY[provider.model]) {
    // Its cost would count as zero, and the monthly limit would never stop it.
    logError(`The price of model "${provider.model}" is not known. Agents answer without a model.`);
    return undefined;
  }
  return createGuardedSelector({ select: createExcerptSelector(provider) });
}
