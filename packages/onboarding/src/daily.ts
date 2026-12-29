import type { AuditLog, Mailer } from "@xvois/identity";
import { XvoisError } from "@xvois/shared";
import type { Store } from "@xvois/store";
import type { SiteClaims } from "@xvois/trust";
import { CONTENTS, type ContentHead, type ContentStore, type SiteContent } from "./content-store.js";
import { DEALS, DEALS_KEPT_MS } from "./deals.js";
import { GLANCES } from "./glances.js";
import { COUNTERS, DAY_MS, randomId, timedId } from "./limits.js";
import { PREVIEWS, type PreviewRecord, type Previews } from "./previews.js";
import { REPORTS, type Report } from "./reports.js";
import { RESULTS, RESULTS_KEPT_MS } from "./results.js";
import {
  describeSite,
  firstEnd,
  isHeldByXvois,
  proofOf,
  SITES,
  staleNotice,
  type Hold,
  type Situation,
  type SiteRecord,
} from "./site-record.js";
import { QUEUE, type QueueEntry, type SiteTools } from "./site-service.js";

const HOUR_MS = 3_600_000;
/** Shorter than a day, so a job that starts at the same time every day never skips one. */
const AGAIN_MS = 20 * HOUR_MS;
const RETRY_MS = 3 * HOUR_MS;
/** A site that is being checked comes back after this when the server stopped in the middle. */
const LEASE_MS = 15 * 60_000;
const UNREAD_WARN_MS = 3 * DAY_MS;
const EXPIRY_WARN_MS = 30 * DAY_MS;
const REPORTS_KEPT_MS = 180 * DAY_MS;
const MAX_MAILED = 30;
const JOBS = "site_jobs";

export interface DailyResult {
  /** Sites that were checked. */
  checked: number;
  /** Websites that were read again. */
  read: number;
  /** Sites with one or more approvals invalidated by this reading. */
  changed: number;
  /** Sites that could not be read because of a website or reader error. */
  unread: number;
  mailed: number;
  /** Old previews, readings for buyers, counters, reports, results, deals and unused content. */
  removed: number;
  failed: number;
  /** True when there is more to do now, so the caller should call again. */
  more: boolean;
}

export interface DailyOptions {
  store: Store;
  claims: SiteClaims;
  audit: AuditLog;
  contents: ContentStore;
  previews: Previews;
  sites: SiteTools;
  mailer: Mailer;
  /** The address of the owner. Undefined when the account does not exist. */
  contactOf: (accountId: string) => Promise<string | undefined>;
  publicUrl: string;
  /** Gets new reports and names that wait for a check. */
  operatorEmail?: string;
  now: () => number;
  /** Sites in one call. */
  maxSites?: number;
  /** After this no new site starts. */
  budgetMs?: number;
  onError?: (error: unknown) => void;
}

/** Something that happened once. `key` is remembered, so nobody gets two mails about it. */
interface Event {
  key: string;
  subject: string;
  text: string;
}

export function createDailyJob(options: DailyOptions): () => Promise<DailyResult> {
  const { store, claims, audit, contents, previews, sites, mailer, now, publicUrl, operatorEmail } = options;
  const maxSites = options.maxSites ?? 30;
  const budgetMs = options.budgetMs ?? 120_000;
  const onError = options.onError ?? ((error: unknown) => console.error("daily job failed for one item", error));

  /** Takes a site out of the queue for a while. Two jobs at once never get the same one. */
  function take(queueId: string, siteId: string): Promise<{ record: SiteRecord; queueId: string } | undefined> {
    return store.transaction(async (tx) => {
      const [entry, record] = await Promise.all([tx.get<QueueEntry>(QUEUE, queueId), tx.get<SiteRecord>(SITES, siteId)]);
      if (!entry) return undefined;
      tx.delete(QUEUE, queueId);
      if (record?.queueId !== queueId) return undefined;
      const next = { ...record, queueId: timedId(now() + LEASE_MS, randomId()) };
      tx.set(QUEUE, next.queueId, entry);
      tx.set(SITES, siteId, next);
      return { record: next, queueId: next.queueId };
    });
  }

  function putBack(siteId: string, queueId: string, afterMs: number): Promise<void> {
    return store.transaction(async (tx) => {
      const [entry, record] = await Promise.all([tx.get<QueueEntry>(QUEUE, queueId), tx.get<SiteRecord>(SITES, siteId)]);
      if (!entry || record?.queueId !== queueId) return;
      const next = timedId(now() + afterMs, randomId());
      tx.delete(QUEUE, queueId);
      tx.set(QUEUE, next, entry);
      tx.set(SITES, siteId, { ...record, queueId: next });
    });
  }

  /** Remembers the events before the mail goes out. Only a mail that was refused is tried again. */
  async function send(siteId: string, to: string, events: readonly Event[]): Promise<boolean> {
    const mark = (change: (mailed: string[]) => string[]) =>
      store.transaction(async (tx) => {
        const record = await tx.get<SiteRecord>(SITES, siteId);
        if (!record) return [];
        const before = record.mailed;
        const mailed = change(before).slice(-MAX_MAILED);
        tx.set(SITES, siteId, { ...record, mailed });
        return events.filter(({ key }) => !before.includes(key));
      });
    const fresh = await mark((mailed) => [...mailed, ...events.map(({ key }) => key).filter((key) => !mailed.includes(key))]);
    const [first] = fresh;
    if (!first) return false;
    try {
      await mailer.send({ to, subject: first.subject, text: `${fresh.map(({ text }) => text).join("\n\n")}\n` });
      return true;
    } catch (error) {
      const keys = new Set(fresh.map(({ key }) => key));
      await mark((mailed) => mailed.filter((key) => !keys.has(key)));
      throw error;
    }
  }

  async function checkSite(siteId: string, from: SiteRecord, result: DailyResult): Promise<void> {
    const ownership = await claims.recheck(from.domain);
    const proof = proofOf(from, ownership);
    let record = from;
    let failure: unknown;
    // Only a website whose owner proved it and approved something is read again. A drafted one may belong to anybody.
    const useful = (proof === "verified" || proof === "missing") && record.approvals !== undefined;
    if (useful && record.updates !== "manual" && now() - Date.parse(record.readAt) >= AGAIN_MS - HOUR_MS) {
      let again: Awaited<ReturnType<SiteTools["readAgain"]>> | undefined;
      try {
        again = await sites.readAgain(record);
      } catch (error) {
        // `readAgain` noted why a website could not be read. The owner hears about it when it lasts.
        if (!(error instanceof XvoisError) || error.code === "RATE_LIMITED") failure = error;
        else result.unread += 1;
      }
      if (again) {
        record = again.record;
        result.read += 1;
        if (again.lost > 0) {
          result.changed += 1;
          const actor = { kind: "system" as const, accountId: record.accountId };
          await audit.record({ actor, action: "sites.refresh", target: record.domain, result: "ok", detail: `${again.lost} changed` });
        }
      }
    }

    const { situation, content } = await sites.look(record);
    const events = ownerEvents(situation, content, now(), `${publicUrl}/sites/${record.domain}`);
    if (events.length > 0) {
      const to = await options.contactOf(record.accountId);
      if (!to) throw new XvoisError("NOT_FOUND", "The account of a site has no mail address.");
      if (await send(siteId, to, events)) result.mailed += 1;
    }
    if (operatorEmail && proof === "verified" && isHeldByXvois(situation) === "review") {
      const { domain, name } = record;
      const text = `The name of this site has letters that can look like another name: ${domain} (${JSON.stringify(name)}).\nCheck it, then allow or stop it with POST ${publicUrl}/api/internal/sites/${domain}.`;
      if (await send(siteId, operatorEmail, [{ key: "operator:review", subject: `Check the site ${domain}`, text }])) result.mailed += 1;
    }
    if (failure) throw failure;
  }

  async function checkSites(result: DailyResult): Promise<void> {
    const endsAt = performance.now() + budgetMs;
    const due = await store.list<QueueEntry>(QUEUE, { limit: maxSites + 1 });
    const waiting = due.filter(({ id }) => id <= timedId(now(), "~"));
    if (waiting.length > maxSites) result.more = true;
    const queue = waiting.slice(0, maxSites);
    const worker = async () => {
      for (let entry = queue.shift(); entry; entry = queue.shift()) {
        if (performance.now() > endsAt) {
          result.more = true;
          return;
        }
        const { siteId } = entry.data;
        try {
          const taken = await take(entry.id, siteId);
          if (!taken) continue;
          result.checked += 1;
          let again = AGAIN_MS;
          try {
            await checkSite(siteId, taken.record, result);
          } catch (error) {
            again = RETRY_MS;
            throw error;
          } finally {
            await putBack(siteId, taken.queueId, again);
          }
        } catch (error) {
          result.failed += 1;
          onError(error);
        }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
  }

  /** Removes items whose id starts with a time that has passed. */
  async function removeOld(collection: string, before: number, limit: number, result: DailyResult, remove?: (id: string) => Promise<void>) {
    const old = (await store.list(collection, { limit })).filter(({ id }) => id < timedId(before, ""));
    for (const { id } of old) {
      await (remove ? remove(id) : store.transaction(async (tx) => tx.delete(collection, id)));
      result.removed += 1;
    }
    if (old.length === limit) result.more = true;
  }

  /** Content that nothing points to, left by a server that stopped in the middle. Looks at a few versions each time. */
  async function removeUnused(result: DailyResult): Promise<void> {
    const limit = 100;
    const after = (await store.get<{ after: string }>(JOBS, "contents"))?.after ?? "";
    const heads = await store.list<ContentHead>(CONTENTS, { limit, ...(after ? { after } : {}) });
    for (const { id, data } of heads) {
      if (now() - data.at < DAY_MS) continue;
      const [kind = "", owner = ""] = data.owner.split(":");
      const user = await store.get<SiteRecord | PreviewRecord>(kind === "site" ? SITES : PREVIEWS, owner);
      if (user?.contentId === id) continue;
      await contents.remove(id);
      result.removed += 1;
    }
    const last = heads.length === limit ? (heads.at(-1)?.id ?? "") : "";
    await store.transaction(async (tx) => tx.set(JOBS, "contents", { after: last }));
  }

  async function mailReports(result: DailyResult): Promise<void> {
    if (!operatorEmail) return;
    const open = await store.list<Report>(REPORTS, { where: { field: "open", value: true }, limit: 50 });
    const mark = (ids: readonly string[], value: boolean) =>
      store.transaction(async (tx) => {
        const reports = await Promise.all(ids.map((id) => tx.get<Report>(REPORTS, id)));
        const changed = reports.flatMap((report, index) => (report && report.open !== value ? [{ id: ids[index] ?? "", report }] : []));
        for (const { id, report } of changed) tx.set(REPORTS, id, { ...report, open: value });
        return changed;
      });
    const fresh = await mark(
      open.map(({ id }) => id),
      false,
    );
    if (fresh.length === 0) return;
    // Written by strangers, so it is quoted and cannot look like a part of this mail.
    const text = fresh.map(({ report }) => `${report.at} ${report.domain}\n${JSON.stringify(report.reason)}`).join("\n\n");
    try {
      await mailer.send({ to: operatorEmail, subject: `${fresh.length} new reports about agents`, text: `${text}\n` });
      result.mailed += 1;
    } catch (error) {
      await mark(
        fresh.map(({ id }) => id),
        true,
      );
      throw error;
    }
  }

  return async () => {
    const result: DailyResult = { checked: 0, read: 0, changed: 0, unread: 0, mailed: 0, removed: 0, failed: 0, more: false };
    const steps = [
      () => checkSites(result),
      () => mailReports(result),
      () => removeOld(PREVIEWS, now(), 100, result, previews.remove),
      () => removeOld(GLANCES, now(), 300, result),
      () => removeOld(COUNTERS, now(), 300, result),
      () => removeOld(REPORTS, now() - REPORTS_KEPT_MS, 100, result),
      () => removeOld(RESULTS, now() - RESULTS_KEPT_MS, 300, result),
      () => removeOld(DEALS, now() - DEALS_KEPT_MS, 300, result),
      () => removeUnused(result),
    ];
    for (const step of steps) {
      try {
        await step();
      } catch (error) {
        result.failed += 1;
        onError(error);
      }
    }
    return result;
  };
}

/** What the owner has to know. Each key names one event, so a state that lasts gives one mail. */
function ownerEvents(situation: Situation, content: SiteContent, now: number, link: string): Event[] {
  const { record, ownership, hold } = situation;
  const { domain, approvals, changed, unread } = record;
  const events: Event[] = [];
  // Somebody who never proved the domain gets no mail about it.
  if (!approvals) return hold?.action === "stop" && proofOf(record, ownership) === "verified" ? [stopped(domain, hold, link)] : [];
  const { notice } = describeSite(situation, content, now);
  const add = (key: string, subject: string, text: string) => events.push({ key, subject, text: `${text}\n${link}` });

  if (hold?.action === "stop") events.push(stopped(domain, hold, link));
  const proof = proofOf(record, ownership);
  if (proof === "moved") {
    add(`moved:${ownership?.epoch}`, `${domain} belongs to another account now`, `Another account proved ${domain}. Your agent is off.`);
    return events;
  }
  if (proof === "lapsed") {
    const text = `XVOIS could not find the proof of ${domain} any more, so the agent is off. Put the line, record or file back, then check the domain again.`;
    add(`lapsed:${ownership?.missingSince ?? ownership?.verifiedAt}`, `The agent of ${domain} is off`, text);
    return events;
  }
  if (ownership?.missingSince) add(`missing:${ownership.missingSince}`, `The proof of ${domain} is gone`, notice ?? "");
  if (changed) {
    const text = `Something you approved for ${domain} changed on the website, so the agent does not use it any more. The rest still works. Look at the new version and approve it.`;
    add(`changed:${changed.at}`, `${domain} changed. Your approval is needed`, text);
  }
  if (unread && now - Date.parse(unread.since) >= UNREAD_WARN_MS) {
    const text = `XVOIS could not read ${domain} since ${unread.since.slice(0, 10)}. ${unread.reason} The agent stops using what it cannot check after 7 days.`;
    add(`unread:${unread.since}`, `XVOIS cannot read ${domain}`, text);
  }
  const stale = unread ? undefined : staleNotice(record, now);
  if (stale) add(`stale:${record.readAt}`, `Update the data of ${domain}`, stale);
  const { at: endsAt } = firstEnd(approvals);
  const end = Date.parse(endsAt);
  if (end <= now)
    add(`ended:${endsAt}`, `The approvals of ${domain} ran out`, "The agent does not use that content until you approve it again.");
  else if (end - now < EXPIRY_WARN_MS) {
    const text = `Your approvals for ${domain} hold until ${endsAt.slice(0, 10)}. Look at the content and approve it again before that.`;
    add(`ending:${endsAt}`, `Approve the content of ${domain} again`, text);
  }
  return events;
}

const stopped = (domain: string, hold: Hold, link: string): Event => ({
  key: `stopped:${hold.at}`,
  subject: `XVOIS stopped the agent of ${domain}`,
  text: `XVOIS stopped the agent of ${domain}. Contact XVOIS to have it checked again.\n${link}`,
});
