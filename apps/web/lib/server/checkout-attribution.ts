import { createHash } from "node:crypto";
import type { Store } from "@xvois/store";

type Environment = "sandbox" | "production";
type Seller = { seller: string; environment: Environment };
type Total = { currency: string; amount: number };
type Approval = Seller &
  Total & {
    requestId: string;
    buyerAccountId: string;
    buyerAgent?: string;
    independent?: boolean;
    offerId: string;
    quoteId: string;
    quoteFingerprint: string;
  };
/** `buyerAccountId` is gone once the buyer deleted the account. */
type Attempt = Omit<Approval, "buyerAccountId"> & {
  buyerAccountId?: string;
  buyerAgent: string;
  authorizedAt: string;
  checkoutId?: string;
  orderId?: string;
  verifiedAt?: string;
  state?: "open" | "closed" | "verified";
};
type ReconciliationLookup = Seller & Total & { checkoutId: string };
type ReconciliationResult = { status: "pending" | "closed" } | { status: "confirmed"; orderId: string };
type Completion = Seller & Total & { checkoutId: string; orderId: string };
type CompletedOrder = Attempt & { checkoutId: string; orderId: string; verifiedAt: string };

const ATTEMPTS = "commerce_purchase_attempts";
const SESSIONS = "commerce_checkout_sessions";
const COMPLETIONS = "commerce_verified_orders";

function key({ environment, seller }: Seller, value: string) {
  return createHash("sha256")
    .update(JSON.stringify([environment, seller, value]))
    .digest("hex");
}

function sameApproval(attempt: Attempt, approval: Approval) {
  return (
    attempt.buyerAccountId === approval.buyerAccountId &&
    attempt.buyerAgent === (approval.buyerAgent ?? "vois") &&
    Boolean(attempt.independent) === Boolean(approval.independent) &&
    attempt.offerId === approval.offerId &&
    attempt.quoteId === approval.quoteId &&
    attempt.quoteFingerprint === approval.quoteFingerprint &&
    attempt.currency === approval.currency &&
    attempt.amount === approval.amount
  );
}

export function createCheckoutAttribution(store: Store, now = () => new Date()) {
  async function complete(evidence: Completion) {
    const { checkoutId, orderId, amount, currency, environment } = evidence;
    const id = key(evidence, orderId);
    const verifiedAt = now().toISOString();
    return store.transaction(async (tx) => {
      const link = await tx.get<{ attemptId: string }>(SESSIONS, key(evidence, checkoutId));
      if (!link) return;
      const attempt = await tx.get<Attempt>(ATTEMPTS, link.attemptId);
      if (!attempt || attempt.checkoutId !== checkoutId || attempt.amount !== amount || attempt.currency !== currency) return;
      const existing = await tx.get<CompletedOrder>(COMPLETIONS, id);
      if (existing) return existing.checkoutId === checkoutId ? { id, environment } : undefined;
      if (attempt.orderId) return;
      const verified = { ...attempt, checkoutId, orderId, state: "verified", verifiedAt };
      tx.set(ATTEMPTS, link.attemptId, verified);
      tx.set(COMPLETIONS, id, { ...verified, verifiedAt });
      return { id, environment };
    });
  }

  return {
    authorize(approval: Approval): Promise<boolean> {
      const id = key(approval, approval.requestId);
      const authorizedAt = now().toISOString();
      return store.transaction(async (tx) => {
        const current = await tx.get<Attempt>(ATTEMPTS, id);
        if (current) return sameApproval(current, approval);
        tx.set(ATTEMPTS, id, { ...approval, buyerAgent: approval.buyerAgent ?? "vois", authorizedAt });
        return true;
      });
    },

    bind(approval: Approval, checkoutId: string): Promise<boolean> {
      const id = key(approval, approval.requestId);
      const checkoutKey = key(approval, checkoutId);
      return store.transaction(async (tx) => {
        const attempt = await tx.get<Attempt>(ATTEMPTS, id);
        const link = await tx.get<{ attemptId: string }>(SESSIONS, checkoutKey);
        if (!attempt || !sameApproval(attempt, approval)) return false;
        if (attempt.checkoutId === checkoutId && link?.attemptId === id) return true;
        if (attempt.checkoutId || link) return false;
        tx.set(SESSIONS, checkoutKey, { attemptId: id });
        tx.set(ATTEMPTS, id, { ...attempt, checkoutId, state: "open" });
        return true;
      });
    },

    complete,

    /**
     * Takes the account out of its purchase records, which stay as proof of the order. Safe to repeat. Attempts go first,
     * because `complete` copies the account from there.
     */
    async forgetBuyer(accountId: string): Promise<void> {
      for (const collection of [ATTEMPTS, COMPLETIONS]) {
        let after: string | undefined;
        for (;;) {
          const page = await store.list<Attempt>(collection, { where: { field: "buyerAccountId", value: accountId }, after, limit: 500 });
          for (const { id } of page) {
            await store.transaction(async (tx) => {
              const current = await tx.get<Attempt>(collection, id);
              if (current?.buyerAccountId !== accountId) return;
              const { buyerAccountId: _, ...rest } = current;
              tx.set(collection, id, rest);
            });
          }
          if (page.length < 500) break;
          after = page.at(-1)?.id;
        }
      }
    },

    async buyerStatus(seller: string, requestId: string, buyerAgent: string) {
      const attempt = await store.get<Attempt>(ATTEMPTS, key({ seller, environment: "production" }, requestId));
      if (!attempt || attempt.buyerAgent !== buyerAgent) return;
      return { status: attempt.state ?? "authorized", ...(attempt.orderId && { orderId: attempt.orderId }) };
    },

    async reconcile(
      readSeller: (checkout: ReconciliationLookup) => Promise<ReconciliationResult>,
      batch?: { limit: number; after?: string },
    ): Promise<{ checked: number; verified: number; closed: number; retry: number; next?: string }> {
      const result = { checked: 0, verified: 0, closed: 0, retry: 0 };
      const limit = batch?.limit ?? 100;
      let after = batch?.after;
      for (;;) {
        const page = await store.list<Attempt>(ATTEMPTS, { where: { field: "state", value: "open" }, after, limit });
        for (const { id, data } of page) {
          const { checkoutId, seller, environment, currency, amount } = data;
          if (!checkoutId) continue;
          result.checked++;
          const checkout = { checkoutId, seller, environment, currency, amount };
          const evidence = await readSeller(checkout).catch(() => undefined);
          if (!evidence || evidence.status === "pending") {
            result.retry++;
          } else if (evidence.status === "confirmed") {
            if (await complete({ ...checkout, orderId: evidence.orderId })) result.verified++;
            else result.retry++;
          } else {
            await store.transaction(async (tx) => {
              const current = await tx.get<Attempt>(ATTEMPTS, id);
              if (current?.state !== "open") return;
              tx.set(ATTEMPTS, id, { ...current, state: "closed" });
            });
            result.closed++;
          }
        }
        if (page.length < limit) return result;
        after = page.at(-1)?.id;
        if (batch) return { ...result, next: after };
      }
    },

    async successful({ from, until, seller }: { from: string; until: string; seller?: string }): Promise<number> {
      const start = new Date(from).toISOString();
      const end = new Date(until).toISOString();
      let count = 0;
      let after: string | undefined;
      for (;;) {
        const page = await store.list<CompletedOrder>(COMPLETIONS, {
          where: seller ? { field: "seller", value: seller } : { field: "environment", value: "production" },
          after,
          limit: 500,
        });
        for (const { data } of page) if (data.environment === "production" && data.verifiedAt >= start && data.verifiedAt < end) count++;
        if (page.length < 500) return count;
        after = page.at(-1)?.id;
      }
    },

    async crossAgentRate({ from, until, days }: { from: string; until: string; days: number }) {
      const start = Date.parse(from);
      const end = Date.parse(until);
      const window = days * 86_400_000;
      const asOf = now().getTime();
      let authorized = 0;
      let successful = 0;
      let after: string | undefined;
      for (;;) {
        const page = await store.list<Attempt>(ATTEMPTS, { where: { field: "independent", value: true }, after, limit: 500 });
        for (const { data } of page) {
          const authorizedAt = Date.parse(data.authorizedAt);
          const deadline = authorizedAt + window;
          if (data.environment !== "production" || authorizedAt < start || authorizedAt >= end || deadline > asOf) continue;
          authorized++;
          if (data.verifiedAt && Date.parse(data.verifiedAt) <= deadline) successful++;
        }
        if (page.length < 500) return { authorized, successful, rate: authorized === 0 ? null : successful / authorized };
        after = page.at(-1)?.id;
      }
    },
  };
}
