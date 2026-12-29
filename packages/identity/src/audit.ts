import { createHash, randomBytes } from "node:crypto";
import type { Store } from "@xvois/store";
import type { AuditEntry, AuditLog } from "./contract.js";

/** Later than any date XVOIS will see. Counting down from it makes the newest entry sort first. */
const END_OF_TIME = 9_999_999_999_999;

export function createAuditLog(options: { store: Store; now?: () => number }): AuditLog {
  const now = options.now ?? Date.now;
  // One collection per account keeps a page of entries to one small read.
  const collection = (accountId: string) => `audit_${createHash("sha256").update(accountId).digest("hex").slice(0, 40)}`;
  return {
    async record({ actor, ...entry }) {
      const at = now();
      const id = `${String(END_OF_TIME - at).padStart(13, "0")}-${randomBytes(6).toString("hex")}`;
      const stored: Omit<AuditEntry, "id"> = {
        ...entry,
        at: new Date(at).toISOString(),
        accountId: actor.accountId,
        actor: actor.kind === "agent" ? { kind: actor.kind, clientId: actor.clientId, grantId: actor.grantId } : { kind: actor.kind },
      };
      await options.store.transaction(async (tx) => tx.set(collection(actor.accountId), id, { ...stored }));
    },
    async list(accountId, { before, limit = 50 } = {}) {
      const found = await options.store.list<Omit<AuditEntry, "id">>(collection(accountId), {
        limit,
        ...(before ? { after: before } : {}),
      });
      return found.map(({ id, data }) => ({ id, ...data }));
    },
  };
}
