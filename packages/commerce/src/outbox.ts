import type { StoreDocument } from "@xvois/store";
import type { Order, OrderState } from "./types.js";

/** Section 7 of docs/architecture/commerce-contracts.md. */
export interface WebhookEvent {
  id: string;
  type: `order.${OrderState}`;
  at: string;
  test: true;
  data: { orderId: string; sellerDomain: string; state: OrderState; quoteId: string };
}

/** `skipped` means that the seller had no active endpoint when the event was due. */
export type OutboxStatus = "pending" | "delivered" | "failed" | "skipped";

export interface OutboxRecord extends StoreDocument {
  event: WebhookEvent;
  sellerDomain: string;
  status: OutboxStatus;
  attempts: number;
  nextAttemptAt: string;
  lastStatus?: number;
  lastError?: string;
}

/** One record for each order event from `fromIndex` on. Ids are stable for an order and sort by time. */
export function outboxRecords(order: Order, fromIndex = 0): Array<{ id: string; record: OutboxRecord }> {
  return order.events.slice(fromIndex).map(({ state, at }, offset) => {
    const time = String(Date.parse(at)).padStart(15, "0");
    const id = `evt_${time}_${order.id.slice(0, 16)}_${String(fromIndex + offset).padStart(2, "0")}`;
    const data = { orderId: order.id, sellerDomain: order.sellerDomain, state, quoteId: order.quote.quoteId };
    const event: WebhookEvent = { id, type: `order.${state}`, at, test: true, data };
    return { id, record: { event, sellerDomain: order.sellerDomain, status: "pending", attempts: 0, nextAttemptAt: at } };
  });
}
