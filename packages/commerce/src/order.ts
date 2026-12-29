import { XvoisError } from "@xvois/shared";
import type { Order, OrderActor, OrderActorKind, OrderState } from "./types.js";

type Transitions = Partial<Record<OrderState, readonly OrderActorKind[]>>;

/**
 * From, to, and who may cause it. Anything absent is refused.
 * `system` grants consent only for a mandate that a person signed. `human` cancels by refusing consent.
 */
export const ORDER_TRANSITIONS: Readonly<Record<OrderState, Transitions>> = {
  quoted: { consent_requested: ["buyer"], canceled: ["buyer"], expired: ["system"] },
  consent_requested: { consent_granted: ["human", "system"], canceled: ["buyer", "human"], expired: ["system"] },
  consent_granted: { accepted: ["seller"], declined: ["seller"], canceled: ["buyer"], expired: ["system"] },
  accepted: { fulfilled: ["seller"], expired: ["system"] },
  fulfilled: { completed: ["buyer", "system"], disputed: ["buyer"] },
  disputed: { completed: ["seller"], canceled: ["seller"] },
  completed: {},
  declined: {},
  canceled: {},
  expired: {},
};

export function canTransition(from: OrderState, to: OrderState, actor: OrderActorKind): boolean {
  return ORDER_TRANSITIONS[from][to]?.includes(actor) ?? false;
}

export interface OrderTransition {
  to: OrderState;
  actor: OrderActor;
  at: string;
  note?: string;
}

/** Returns the order after the move. Pure: the given order is not changed. */
export function transitionOrder(order: Order, { to, actor, at, note }: OrderTransition): Order {
  const actors = ORDER_TRANSITIONS[order.state][to];
  if (!actors) {
    throw new XvoisError("ORDER_INVALID_STATE", `An order cannot go from ${order.state} to ${to}.`, { state: order.state, to });
  }
  if (!actors.includes(actor.kind)) {
    throw new XvoisError("FORBIDDEN", `A ${actor.kind} cannot move an order from ${order.state} to ${to}.`, { state: order.state, to });
  }
  const event = { state: to, at, actor: { kind: actor.kind, id: actor.id }, ...(note ? { note } : {}) };
  return { ...order, state: to, updatedAt: at, events: [...order.events, event] };
}

/** The move that a passed deadline forces, if any. A deadline has passed at its exact time. */
export function dueTransition(order: Order, now: string): { to: "expired" | "completed"; note: string } | undefined {
  const passed = (deadline: string | undefined) => deadline !== undefined && Date.parse(now) >= Date.parse(deadline);
  switch (order.state) {
    case "quoted":
    case "consent_requested":
      return passed(order.quote.validUntil) ? { to: "expired", note: "The quote expired before consent was given." } : undefined;
    case "consent_granted":
      return passed(order.acceptBy) ? { to: "expired", note: "The seller did not accept in time." } : undefined;
    case "accepted":
      return passed(order.fulfillBy) ? { to: "expired", note: "The seller did not fulfill in time." } : undefined;
    case "fulfilled":
      return passed(order.reviewBy) ? { to: "completed", note: "The review period ended without a dispute." } : undefined;
    default:
      return undefined;
  }
}
