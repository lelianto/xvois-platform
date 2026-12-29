import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { XvoisError } from "@xvois/shared";
import type { Store, StoreDocument, StoreTransaction } from "@xvois/store";
import { canonicalStringify, hashQuote, type CompactSigner, type Quote } from "@xvois/trust";
import { systemClock, toDocument } from "./documents.js";
import {
  isMandateId,
  mandateLimitReasons,
  mandateUsageId,
  utcMonth,
  verifyMandateSignature,
  type MandateKeyResolver,
  type MandateRecord,
  type MandateUsageRecord,
} from "./mandate.js";
import { dueTransition, transitionOrder, type OrderTransition } from "./order.js";
import { outboxRecords } from "./outbox.js";
import { consentMatchesQuote, signOrderConsent, signReceipt } from "./proofs.js";
import type { Order, OrderActor, OrderState } from "./types.js";

const HOUR_MS = 3_600_000;
export const ACCEPT_WINDOW_MS = 24 * HOUR_MS;
export const FULFILL_WINDOW_MS = 72 * HOUR_MS;
export const REVIEW_WINDOW_MS = 24 * HOUR_MS;
export const ORDER_RETENTION_MS = 7 * 24 * HOUR_MS;
/** A link also stops working when the quote expires, which is usually sooner. */
export const APPROVAL_LINK_TTL_MS = HOUR_MS / 2;
/** A repeated `place` adds a link, since the first answer may have been lost. The oldest links drop out. */
const MAX_APPROVAL_LINKS = 20;
const MAX_NOTE_LENGTH = 500;
const SWEEP_PAGE = 100;

export type OrderAction = "accept" | "decline" | "fulfill" | "complete" | "dispute" | "resolve" | "cancel";

/** `resolve` settles a dispute as completed. A seller settles it the other way with `cancel`. */
const ACTION_TARGETS: ReadonlyMap<OrderAction, OrderState> = new Map([
  ["accept", "accepted"],
  ["decline", "declined"],
  ["fulfill", "fulfilled"],
  ["complete", "completed"],
  ["dispute", "disputed"],
  ["resolve", "completed"],
  ["cancel", "canceled"],
]);

interface ApprovalLink {
  hash: string;
  expiresAt: string;
}

/** What `orders` holds: the order, plus the hashes of its unused approval links. */
type StoredOrder = Order & { approvals?: ApprovalLink[] };

export interface OrderServiceOptions {
  store: Store;
  now?: () => string;
  /** Returns the quote only when its signature is valid for the seller domain. Throws otherwise. */
  verifyQuote: (quote: unknown) => Promise<Quote>;
  consentSigner: CompactSigner;
  /** The link is `<approvalBaseUrl>/<orderId>#token=<token>`. Browsers never send the part after `#`. */
  approvalBaseUrl: string;
  /** Without it, an order that names a mandate is refused. */
  mandatePublicKey?: MandateKeyResolver;
}

const sha256 = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");
const plus = (at: string, ms: number): string => new Date(Date.parse(at) + ms).toISOString();
const reached = (deadline: string, now: string): boolean => Date.parse(now) >= Date.parse(deadline);
const notFound = (): XvoisError => new XvoisError("NOT_FOUND", "Order not found.");

function publicOrder({ approvals: _approvals, ...order }: StoredOrder): Order {
  return order;
}

/** Keeps test orders and their deadlines. No method here moves money (ADR-006). */
export class OrderService {
  private readonly store: Store;
  private readonly now: () => string;
  private readonly options: OrderServiceOptions;
  private readonly approvalBase: string;

  constructor(options: OrderServiceOptions) {
    this.options = options;
    this.store = options.store;
    this.now = options.now ?? systemClock;
    this.approvalBase = new URL(options.approvalBaseUrl).href.replace(/\/+$/, "");
  }

  /** `buyerId` always comes from the authenticated caller. */
  async place(input: {
    buyerId: string;
    idempotencyKey: string;
    quote: unknown;
    mandateId?: string;
  }): Promise<{ order: Order; created: boolean; approvalUrl?: string }> {
    const { buyerId, idempotencyKey, mandateId } = input;
    if (typeof buyerId !== "string" || !buyerId.trim()) throw new XvoisError("INVALID_ARGUMENTS", "A buyer is required.");
    // Without ":" in the key, no two pairs of buyer and key can share an id.
    if (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9._-]{1,200}$/.test(idempotencyKey)) {
      throw new XvoisError("INVALID_ARGUMENTS", "The idempotency key must be 1 to 200 letters, digits, dots, dashes, or underscores.");
    }
    if (mandateId !== undefined && !isMandateId(mandateId)) {
      throw new XvoisError("MANDATE_INVALID", "The mandate is not valid for this buyer.");
    }
    const id = sha256(`${buyerId}:${idempotencyKey}`);
    const requestHash = sha256(canonicalStringify({ quote: input.quote, mandateId }));
    const token = randomBytes(32).toString("base64url");
    const answer = ({ order, created }: { order: StoredOrder; created: boolean }) => ({
      order: publicOrder(order),
      created,
      ...(order.state === "consent_requested" ? { approvalUrl: `${this.approvalBase}/${id}#token=${token}` } : {}),
    });

    // A repeated call gets its order back even when the quote has expired since.
    const replayed = await this.store.transaction(async (tx) => {
      const existing = await this.load(tx, id);
      return existing && this.replay(tx, existing, requestHash, token);
    });
    if (replayed) return answer(replayed);

    const quote = await this.checkQuote(input.quote);
    const mandateKey = mandateId === undefined ? undefined : await this.findMandateKey(mandateId, buyerId);

    const placed = await this.store.transaction(async (tx) => {
      const existing = await this.load(tx, id);
      if (existing) return this.replay(tx, existing, requestHash, token);
      const now = this.now();
      const period = utcMonth(now);
      const leftover = await tx.get<StoredOrder & StoreDocument>("orders", id);
      const record = mandateId === undefined ? undefined : await tx.get<MandateRecord>("mandates", mandateId);
      const usageId = mandateId === undefined ? undefined : mandateUsageId(mandateId, period);
      const usage = usageId === undefined ? undefined : await tx.get<MandateUsageRecord>("mandate_usage", usageId);

      const buyer: OrderActor = { kind: "buyer", id: buyerId };
      let order: StoredOrder = {
        id,
        test: true,
        buyerId,
        sellerDomain: quote.merchant.domain.toLowerCase(),
        quote,
        quoteHash: hashQuote(quote),
        requestHash,
        state: "quoted",
        ...(mandateId === undefined ? {} : { mandateId }),
        acceptBy: plus(now, ACCEPT_WINDOW_MS),
        fulfillBy: plus(now, FULFILL_WINDOW_MS),
        createdAt: now,
        updatedAt: now,
        deleteAfter: plus(now, ORDER_RETENTION_MS),
        events: [{ state: "quoted", at: now, actor: buyer }],
      };

      const reasons: string[] = [];
      if (mandateId !== undefined && usageId !== undefined) {
        if (!record || !mandateKey || record.buyerId !== buyerId || !verifyMandateSignature(record.mandate, mandateKey)) {
          throw new XvoisError("MANDATE_INVALID", "The mandate is not valid for this buyer.");
        }
        const { total } = quote.totals;
        const used = { amount: usage?.amount ?? 0, currency: usage?.currency ?? record.mandate.maxPerMonth.currency };
        if (record.revokedAt) reasons.push("The mandate was revoked.");
        reasons.push(...mandateLimitReasons(record.mandate, { quote, used, now }));
        if (reasons.length === 0) {
          order = transitionOrder(order, { to: "consent_requested", actor: buyer, at: now });
          order = transitionOrder(order, { to: "consent_granted", actor: { kind: "system", id: `mandate:${mandateId}` }, at: now });
          order.mandatePeriod = period;
          order.consent = await signOrderConsent(order, { method: "mandate", mandateId }, now, this.options.consentSigner);
          const next: MandateUsageRecord = { mandateId, period, amount: used.amount + total.amount, currency: used.currency };
          tx.set("mandate_usage", usageId, toDocument(next));
        }
      }
      if (order.state === "quoted") {
        const note = reasons.length > 0 ? `The mandate does not cover this order. ${reasons.join(" ")}` : undefined;
        order = transitionOrder(order, { to: "consent_requested", actor: buyer, at: now, ...(note ? { note } : {}) });
        order.approvals = [this.approvalLink(order, token, now)];
      }
      if (leftover) for (const { id: eventId } of outboxRecords(leftover)) tx.delete("outbox", eventId);
      this.save(tx, order, 0);
      return { order, created: true };
    });
    return answer(placed);
  }

  /** The order behind an approval link, so that the page can show it. Does not use the link up. */
  async getForApproval(input: { orderId: string; approvalToken: string }): Promise<Order> {
    const order = await this.settle(input.orderId);
    if (!order) throw notFound();
    this.checkApproval(order, input.approvalToken);
    return publicOrder(order);
  }

  /**
   * `humanId` must be the id of a signed-in person. The buyer agent receives the link, so holding
   * the token alone does not show that a person decided.
   */
  async approve(input: { orderId: string; approvalToken: string; decision: "approve" | "deny"; humanId: string }): Promise<Order> {
    const { orderId, approvalToken, decision, humanId } = input;
    if (decision !== "approve" && decision !== "deny") throw new XvoisError("INVALID_ARGUMENTS", "Unknown decision.");
    return this.change(orderId, (order, now) => {
      this.checkApproval(order, approvalToken);
      const person = typeof humanId === "string" ? humanId.trim() : "";
      if (!person || person.toLowerCase() === order.buyerId.trim().toLowerCase()) {
        throw new XvoisError("FORBIDDEN", "A person other than the buyer agent must decide.");
      }
      return { to: decision === "approve" ? "consent_granted" : "canceled", actor: { kind: "human", id: person }, at: now };
    });
  }

  async act(input: { orderId: string; actor: OrderActor; action: OrderAction; note?: string }): Promise<Order> {
    const { orderId, actor, action, note } = input;
    const to = ACTION_TARGETS.get(action);
    if (!to) throw new XvoisError("INVALID_ARGUMENTS", "Unknown order action.");
    if (note !== undefined && (typeof note !== "string" || note.length > MAX_NOTE_LENGTH)) {
      throw new XvoisError("INVALID_ARGUMENTS", `A note can have at most ${MAX_NOTE_LENGTH} characters.`);
    }
    return this.change(orderId, (order, now) => {
      this.checkParty(order, actor);
      if (action === "resolve" && order.state !== "disputed") {
        throw new XvoisError("ORDER_INVALID_STATE", "Only a disputed order can be resolved.", { state: order.state });
      }
      return { to, actor, at: now, ...(note ? { note } : {}) };
    });
  }

  async get(input: { orderId: string; actor: OrderActor }): Promise<Order> {
    const order = await this.settle(input.orderId);
    if (!order) throw notFound();
    this.checkParty(order, input.actor);
    return publicOrder(order);
  }

  /**
   * Applies passed deadlines and deletes orders after 7 days. Checks at most `limit` orders and
   * continues from there next time. One broken order does not stop the rest, but its error is thrown at the end.
   */
  async sweep(limit = 500): Promise<{ checked: number; changed: number; deleted: number }> {
    const result = { checked: 0, changed: 0, deleted: 0 };
    const errors: unknown[] = [];
    let after = (await this.store.get<{ after?: string }>("sweep_state", "orders"))?.after;
    while (result.checked < limit) {
      const page = await this.store.list<StoredOrder & StoreDocument>("orders", {
        limit: Math.min(SWEEP_PAGE, limit - result.checked),
        ...(after === undefined ? {} : { after }),
      });
      for (const { id, data } of page) {
        result.checked += 1;
        after = id;
        try {
          const now = this.now();
          if (reached(data.deleteAfter, now)) {
            if (await this.remove(id)) result.deleted += 1;
          } else if (dueTransition(data, now)) {
            const settled = await this.settle(id);
            if (settled && settled.state !== data.state) result.changed += 1;
          }
        } catch (error) {
          errors.push(error);
        }
      }
      if (page.length === 0) {
        // The end. Orders before the starting point wait for the next run.
        after = undefined;
        break;
      }
    }
    await this.store.transaction(async (tx) => tx.set("sweep_state", "orders", after === undefined ? {} : { after }));
    if (errors.length > 0) throw errors[0];
    return result;
  }

  private async checkQuote(input: unknown): Promise<Quote> {
    let quote: Quote;
    try {
      quote = await this.options.verifyQuote(input);
    } catch (error) {
      if (error instanceof XvoisError) throw error;
      throw new XvoisError("QUOTE_INVALID", "The quote could not be verified.");
    }
    if (reached(quote.validUntil, this.now())) throw new XvoisError("QUOTE_EXPIRED", "The quote has expired.");
    if (quote.priceBasis !== "firm") throw new XvoisError("QUOTE_NOT_FIRM", "Only a firm quote can become an order.");
    const { amount } = quote.totals.total;
    if (!Number.isSafeInteger(amount) || amount <= 0) throw new XvoisError("QUOTE_INVALID", "The quote total must be greater than zero.");
    return quote;
  }

  /** Runs outside the transaction because the resolver may use the network. The signature is checked inside. */
  private async findMandateKey(mandateId: string, buyerId: string): Promise<string | undefined> {
    const record = await this.store.get<MandateRecord>("mandates", mandateId);
    if (!record || record.buyerId !== buyerId) return undefined;
    return this.options.mandatePublicKey?.({ keyId: record.mandate.signature.keyId, buyerId });
  }

  /** An order past its deletion time counts as gone, whether or not a sweep has run. */
  private async load(source: Pick<StoreTransaction, "get">, id: string): Promise<StoredOrder | undefined> {
    if (typeof id !== "string" || !/^[a-f0-9]{64}$/.test(id)) return undefined;
    const order = await source.get<StoredOrder & StoreDocument>("orders", id);
    return order && !reached(order.deleteAfter, this.now()) ? order : undefined;
  }

  private save(tx: StoreTransaction, order: StoredOrder, firstNewEvent: number): void {
    tx.set("orders", order.id, toDocument(order));
    for (const { id, record } of outboxRecords(order, firstNewEvent)) tx.set("outbox", id, toDocument(record));
  }

  private approvalLink(order: Order, token: string, now: string): ApprovalLink {
    const latest = Math.min(Date.parse(now) + APPROVAL_LINK_TTL_MS, Date.parse(order.quote.validUntil));
    return { hash: sha256(token), expiresAt: new Date(latest).toISOString() };
  }

  private async replay(tx: StoreTransaction, existing: StoredOrder, requestHash: string, token: string) {
    if (existing.requestHash !== requestHash) {
      throw new XvoisError("IDEMPOTENCY_CONFLICT", "This idempotency key was already used for another order.");
    }
    const now = this.now();
    const due = dueTransition(existing, now);
    if (due) return { order: await this.move(tx, existing, { ...due, actor: DEADLINE, at: now }), created: false };
    if (existing.state !== "consent_requested") return { order: existing, created: false };
    const approvals = [...(existing.approvals ?? []), this.approvalLink(existing, token, now)].slice(-MAX_APPROVAL_LINKS);
    const order = { ...existing, approvals };
    tx.set("orders", order.id, toDocument(order));
    return { order, created: false };
  }

  /** Applies a passed deadline, if any, and returns the order as it stands now. */
  private async settle(id: string): Promise<StoredOrder | undefined> {
    const snapshot = await this.load(this.store, id);
    if (!snapshot || !dueTransition(snapshot, this.now())) return snapshot;
    return this.store.transaction(async (tx) => {
      const order = await this.load(tx, id);
      const now = this.now();
      const due = order && dueTransition(order, now);
      return due ? this.move(tx, order, { ...due, actor: DEADLINE, at: now }) : order;
    });
  }

  /** Runs one requested move. A deadline that passed first wins: it is saved, and the request is refused. */
  private async change(id: string, decide: (order: StoredOrder, now: string) => OrderTransition): Promise<Order> {
    const { order, late } = await this.store.transaction(async (tx) => {
      const current = await this.load(tx, id);
      if (!current) throw notFound();
      const now = this.now();
      const requested = decide(current, now);
      const due = dueTransition(current, now);
      if (due) return { order: await this.move(tx, current, { ...due, actor: DEADLINE, at: now }), late: true };
      return { order: await this.move(tx, current, requested), late: false };
    });
    if (late && order.state === "expired") throw new XvoisError("ORDER_EXPIRED", "The order has expired.");
    if (late) throw new XvoisError("ORDER_INVALID_STATE", "The review period has ended and the order is complete.", { state: order.state });
    return publicOrder(order);
  }

  /** The only way an existing order changes state: order, mandate usage, and outbox in one transaction. */
  private async move(tx: StoreTransaction, order: StoredOrder, transition: OrderTransition): Promise<StoredOrder> {
    const { to, actor, at } = transition;
    const next: StoredOrder = transitionOrder(order, transition);
    if (to === "consent_granted") {
      next.consent = await signOrderConsent(next, { method: "human", humanId: actor.id }, at, this.options.consentSigner);
    }
    if (to === "accepted" && !consentMatchesQuote(next)) {
      throw new XvoisError("CONSENT_INVALID", "The consent does not match the quote of this order.");
    }
    if (to === "fulfilled") next.reviewBy = plus(at, REVIEW_WINDOW_MS);
    if (to === "completed") next.receipt = await signReceipt(next, at, this.options.consentSigner);
    if (actor.kind === "human") delete next.approvals;
    if (to === "canceled" || to === "declined" || to === "expired") await this.releaseUsage(tx, order);
    this.save(tx, next, order.events.length);
    return next;
  }

  /** Gives the amount back to the month it was counted in, which may not be the current month. */
  private async releaseUsage(tx: StoreTransaction, order: Order): Promise<void> {
    if (order.mandateId === undefined || order.mandatePeriod === undefined) return;
    const usageId = mandateUsageId(order.mandateId, order.mandatePeriod);
    const usage = await tx.get<MandateUsageRecord>("mandate_usage", usageId);
    if (!usage) return;
    tx.set("mandate_usage", usageId, { ...usage, amount: Math.max(0, usage.amount - order.quote.totals.total.amount) });
  }

  private async remove(id: string): Promise<boolean> {
    return this.store.transaction(async (tx) => {
      const order = await tx.get<StoredOrder & StoreDocument>("orders", id);
      const now = this.now();
      if (!order || !reached(order.deleteAfter, now)) return false;
      // An order that nobody read since its deadline has not expired yet, so its usage is still counted.
      if (dueTransition(order, now)?.to === "expired") await this.releaseUsage(tx, order);
      tx.delete("orders", id);
      for (const { id: eventId } of outboxRecords(order)) tx.delete("outbox", eventId);
      return true;
    });
  }

  private checkParty(order: Order, actor: OrderActor): void {
    if (actor.kind !== "buyer" && actor.kind !== "seller") {
      throw new XvoisError("FORBIDDEN", "Only the buyer or the seller can use this order.");
    }
    const owner = actor.kind === "buyer" ? actor.id === order.buyerId : actor.id.toLowerCase() === order.sellerDomain;
    if (!owner) throw notFound();
  }

  private checkApproval(order: StoredOrder, token: string): void {
    const hash = Buffer.from(sha256(String(token)), "hex");
    const link = order.approvals?.find((candidate) => timingSafeEqual(Buffer.from(candidate.hash, "hex"), hash));
    if (!link) throw new XvoisError("CONSENT_INVALID", "The approval link is not valid or was already used.");
    const now = this.now();
    // When the quote itself has expired, the caller reports the order as expired instead.
    if (reached(link.expiresAt, now) && order.state === "consent_requested" && !dueTransition(order, now)) {
      throw new XvoisError("CONSENT_EXPIRED", "The approval link has expired.");
    }
  }
}

const DEADLINE: OrderActor = { kind: "system", id: "deadline" };
