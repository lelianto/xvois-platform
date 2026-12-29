import type { Store } from "@xvois/store";
import type { ResultCounts, ResultSource, SiteResults } from "./contract.js";
import { DAY_MS, timedId } from "./limits.js";
import { SITES, type SiteRecord } from "./site-record.js";

/** One document for one site and one day (UTC). Only numbers: no question, no address and nothing about a visitor. */
export const RESULTS = "site_results";
export const RESULTS_KEPT_MS = 90 * DAY_MS;
const SHOWN_DAYS = 30;

type DayResults = Partial<Record<ResultSource, Partial<ResultCounts>>>;

const none = (): ResultCounts => ({ questions: 0, unanswered: 0, quotes: 0, linksGiven: 0, clicks: 0 });
const KINDS = Object.keys(none()) as Array<keyof ResultCounts>;
const dayStart = (at: number) => Math.floor(at / DAY_MS) * DAY_MS;

/** The documents of the last days, today first. They need no search, because their names follow from the day and the site. */
const idsOf = (siteId: string, now: number, days: number): string[] =>
  Array.from({ length: days }, (_, index) => timedId(dayStart(now) - index * DAY_MS, siteId));

/** Everything that can still be there, for a site that is removed. */
export const allResultIds = (siteId: string, now: number): string[] => idsOf(siteId, now, RESULTS_KEPT_MS / DAY_MS + 1);

export interface Results {
  /** Adds one to each kind. Never throws and never waits long, because a buyer waits for the answer behind it. */
  add(siteId: string, source: ResultSource, kinds: ReadonlyArray<keyof ResultCounts>): Promise<void>;
  read(siteId: string): Promise<SiteResults>;
}

export function createResults(options: {
  store: Store;
  now: () => number;
  onError?: (error: unknown) => void;
  /** After this the answer goes out. The number may still be written. */
  waitMs?: number;
  /** Numbers that are being written. More are left out, so a slow store never gets a longer and longer queue. */
  maxWaiting?: number;
}): Results {
  const { store, now, waitMs = 300, maxWaiting = 20 } = options;
  const onError = options.onError ?? ((error: unknown) => console.error("a result could not be counted", error));
  let waiting = 0;

  async function write(siteId: string, source: ResultSource, kinds: ReadonlyArray<keyof ResultCounts>): Promise<void> {
    const id = timedId(dayStart(now()), siteId);
    try {
      await store.transaction(async (tx) => {
        const [site, day] = await Promise.all([tx.get<SiteRecord>(SITES, siteId), tx.get<DayResults>(RESULTS, id)]);
        // Removed a moment ago. Its numbers went with it.
        if (!site) return;
        const counts = { ...day?.[source] };
        for (const kind of kinds) counts[kind] = (counts[kind] ?? 0) + 1;
        tx.set(RESULTS, id, { ...day, [source]: counts });
      });
    } catch (error) {
      onError(error);
    }
  }

  return {
    async add(siteId, source, kinds) {
      if (kinds.length === 0 || waiting >= maxWaiting) return;
      waiting += 1;
      const written = write(siteId, source, kinds).finally(() => {
        waiting -= 1;
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const enough = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, waitMs);
      });
      await Promise.race([written, enough]);
      clearTimeout(timer);
    },
    async read(siteId) {
      const at = now();
      const days = await Promise.all(idsOf(siteId, at, SHOWN_DAYS).map((id) => store.get<DayResults>(RESULTS, id)));
      const total = (source: ResultSource): ResultCounts => {
        const sum = none();
        for (const day of days) for (const kind of KINDS) sum[kind] += day?.[source]?.[kind] ?? 0;
        return sum;
      };
      const since = new Date(dayStart(at) - (SHOWN_DAYS - 1) * DAY_MS).toISOString();
      return { days: SHOWN_DAYS, since, page: total("page"), agent: total("agent") };
    },
  };
}
