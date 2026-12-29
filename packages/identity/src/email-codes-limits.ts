import { XvoisError } from "@xvois/shared";
import type { Store } from "@xvois/store";
import { digest, expiresOn } from "./accounts-keys.js";

const LIMITS = "signin_limits";

export interface Limit {
  /** Must not hold an address in clear text. */
  key: string;
  max: number;
  windowMs: number;
}

/**
 * Counts in the shared store, so the limits hold for all servers together. Takes one from every limit, or from none and
 * throws `RATE_LIMITED`. `details.first` is true for the first refusal of a window.
 */
export async function takeFromLimits(store: Store, limits: Limit[], now: number): Promise<void> {
  const windows = limits.map((limit) => {
    const window = Math.floor(now / limit.windowMs);
    return { ...limit, id: digest("limit", limit.key, String(limit.windowMs), String(window)), endsAt: (window + 1) * limit.windowMs };
  });
  const refused = await store.transaction(async (tx) => {
    const found = await Promise.all(windows.map(({ id }) => tx.get<{ count: number; refused?: boolean }>(LIMITS, id)));
    const full = windows.findIndex((window, index) => (found[index]?.count ?? 0) >= window.max);
    const window = windows[full];
    if (window) {
      const first = !found[full]?.refused;
      if (first) tx.set(LIMITS, window.id, { ...found[full], refused: true });
      return { first, wait: Math.ceil((window.endsAt - now) / 60_000) };
    }
    windows.forEach(({ id, endsAt }, index) => {
      tx.set(LIMITS, id, { count: (found[index]?.count ?? 0) + 1, expiresOn: expiresOn(endsAt) });
    });
    return undefined;
  });
  if (!refused) return;
  const wait = refused.wait > 90 ? `${Math.ceil(refused.wait / 60)} hours` : `${refused.wait} ${refused.wait === 1 ? "minute" : "minutes"}`;
  throw new XvoisError("RATE_LIMITED", `Too many codes were asked for. Try again in ${wait}.`, { first: refused.first });
}
