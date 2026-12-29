import { createHash, randomBytes } from "node:crypto";
import { XvoisError } from "@xvois/shared";
import type { Store } from "@xvois/store";

export const COUNTERS = "site_counters";
const RUNNING = "site_reads";
const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

export interface Rule {
  /** What is counted, for example `preview` and the address of the client. Stored as a hash. */
  key: string;
  max: number;
  windowMs: number;
  message: string;
}

/** Ids start with the time they run out, so the daily job finds the old ones first. */
export const timedId = (at: number, rest: string) => `${String(at).padStart(13, "0")}-${rest}`;
export const randomId = () => randomBytes(24).toString("hex");

/** People with IPv6 get a whole network of addresses, so the network is what counts. */
export function clientKey(client: string): string {
  if (!client.includes(":") || client.includes(".")) return client;
  const [head = "", tail] = client.toLowerCase().split("%")[0]?.split("::") ?? [];
  const left = head === "" ? [] : head.split(":");
  const right = tail ? tail.split(":") : [];
  const groups = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":");
}

/** Counts in the shared store, so more servers do not mean more requests. Throws `RATE_LIMITED`. */
export async function countUse(store: Store, now: number, rules: readonly Rule[]): Promise<void> {
  await store.transaction(async (tx) => {
    const counted = await Promise.all(
      rules.map(async (rule) => {
        const end = (Math.floor(now / rule.windowMs) + 1) * rule.windowMs;
        const id = timedId(end, createHash("sha256").update(rule.key).digest("hex"));
        return { rule, id, count: (await tx.get<{ count: number }>(COUNTERS, id))?.count ?? 0 };
      }),
    );
    const full = counted.find(({ rule, count }) => count >= rule.max);
    if (full) throw new XvoisError("RATE_LIMITED", full.rule.message);
    for (const { id, count } of counted) tx.set(COUNTERS, id, { count: count + 1 });
  });
}

/** How long one reading may keep its place. Longer than a reading can take. */
export const PLACE_MS = 120_000;

export interface Places {
  /** Runs `work` when a place is free, on all servers together. Waits a little, then throws `RATE_LIMITED`. */
  run<T>(work: () => Promise<T>): Promise<T>;
}

export function createPlaces(options: {
  store: Store;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  places: number;
  /** Places with another name are counted apart. */
  name?: string;
  /** How often to look for a free place, half a second apart. */
  tries?: number;
}): Places {
  const { store, now, sleep, name = "now" } = options;
  type Running = { until: Record<string, number> };

  const change = (update: (until: Record<string, number>) => boolean) =>
    store.transaction(async (tx) => {
      const at = now();
      const running = (await tx.get<Running>(RUNNING, name))?.until ?? {};
      const until = Object.fromEntries(Object.entries(running).filter(([, end]) => end > at));
      const changed = update(until);
      if (changed) tx.set(RUNNING, name, { until });
      return changed;
    });

  return {
    async run(work) {
      const token = randomId();
      const take = () =>
        change((until) => {
          if (Object.keys(until).length >= options.places) return false;
          until[token] = now() + PLACE_MS;
          return true;
        });
      for (let tries = options.tries ?? 30; !(await take()); tries -= 1) {
        if (tries <= 1)
          throw new XvoisError("RATE_LIMITED", "XVOIS is reading other websites right now. Try again in a minute.", { busy: true });
        await sleep(500);
      }
      try {
        return await work();
      } finally {
        await change((until) => delete until[token]);
      }
    },
  };
}
