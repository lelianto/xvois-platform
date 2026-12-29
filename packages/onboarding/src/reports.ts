import type { AuditLog } from "@xvois/identity";
import { XvoisError } from "@xvois/shared";
import type { Store } from "@xvois/store";
import type { SiteClaims } from "@xvois/trust";
import { clientKey, countUse, DAY_MS, randomId, timedId } from "./limits.js";
import { readDomain } from "./names.js";
import { HOLDS, type Hold } from "./site-record.js";

export const REPORTS = "site_reports";
export type Report = { domain: string; reason: string; at: string; open: boolean };

/** The account under which decisions of the operator are kept in the audit log. */
export const OPERATOR_ACCOUNT = "xvois-operator";

export interface Safety {
  /** Anybody may report an agent. Nothing happens to it before a person has looked. */
  report(input: { domain: string; reason: string; client: string }): Promise<void>;
  /** Stops or allows a domain for every account. Only for the operator: the caller checks who asks. */
  decide(input: { domain: string; action: Hold["action"]; reason: string }): Promise<Hold>;
}

export function createSafety(options: {
  store: Store;
  claims: SiteClaims;
  audit: AuditLog;
  allowLoopback: boolean;
  now: () => number;
}): Safety {
  const { store, claims, audit, allowLoopback, now } = options;
  const domainOf = (input: string) => {
    const domain = readDomain(input, { allowLoopback })?.domain;
    if (!domain) throw new XvoisError("INVALID_URL", "This is not the domain of a website.");
    return domain;
  };
  return {
    async report({ domain: input, reason, client }) {
      const domain = domainOf(input);
      await countUse(store, now(), [
        { key: `report ${clientKey(client)}`, max: 5, windowMs: 3_600_000, message: "You sent many reports. Try again later." },
        { key: "report all", max: 500, windowMs: DAY_MS, message: "XVOIS got many reports today. Try again tomorrow." },
      ]);
      const report: Report = { domain, reason, at: new Date(now()).toISOString(), open: true };
      await store.transaction(async (tx) => tx.set(REPORTS, timedId(now(), randomId()), report));
    },
    async decide({ domain: input, action, reason }) {
      const domain = domainOf(input);
      const hold: Hold = { domain, action, reason, at: new Date(now()).toISOString() };
      await store.transaction(async (tx) => tx.set(HOLDS, domain, hold));
      const entry = { action: `operator.${action}`, target: domain, result: "ok" as const };
      await audit.record({ ...entry, actor: { kind: "system", accountId: OPERATOR_ACCOUNT }, detail: reason });
      const owner = await claims.owner(domain);
      // The owner sees that it happened, and not a reason that may name who reported it.
      if (owner) await audit.record({ ...entry, actor: { kind: "system", accountId: owner.accountId } });
      return hold;
    },
  };
}
