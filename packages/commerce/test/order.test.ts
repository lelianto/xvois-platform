import { describe, expect, it } from "vitest";
import {
  canTransition,
  dueTransition,
  ORDER_STATES,
  transitionOrder,
  type Order,
  type OrderActorKind,
  type OrderState,
} from "../src/index.js";
import { makeOrder } from "./helpers.js";

const ACTORS: OrderActorKind[] = ["buyer", "seller", "human", "system"];

/** Section 6.4.1 of the plan, written out by hand so that the test does not repeat the implementation. */
const ALLOWED = new Set([
  "quoted>consent_requested:buyer",
  "quoted>canceled:buyer",
  "quoted>expired:system",
  "consent_requested>consent_granted:human",
  "consent_requested>consent_granted:system",
  "consent_requested>canceled:buyer",
  "consent_requested>canceled:human",
  "consent_requested>expired:system",
  "consent_granted>accepted:seller",
  "consent_granted>declined:seller",
  "consent_granted>canceled:buyer",
  "consent_granted>expired:system",
  "accepted>fulfilled:seller",
  "accepted>expired:system",
  "fulfilled>completed:buyer",
  "fulfilled>completed:system",
  "fulfilled>disputed:buyer",
  "disputed>completed:seller",
  "disputed>canceled:seller",
]);

const NOW = "2027-01-02T00:00:00.000Z";

function attempt(from: OrderState, to: OrderState, kind: OrderActorKind): Order {
  return transitionOrder(makeOrder({ state: from }), { to, actor: { kind, id: "someone" }, at: NOW });
}

describe("order state machine", () => {
  for (const from of ORDER_STATES) {
    it(`allows only the planned moves out of ${from}`, () => {
      for (const to of ORDER_STATES) {
        const listed = ACTORS.some((kind) => ALLOWED.has(`${from}>${to}:${kind}`));
        for (const kind of ACTORS) {
          const allowed = ALLOWED.has(`${from}>${to}:${kind}`);
          expect(canTransition(from, to, kind), `${from}>${to}:${kind}`).toBe(allowed);
          if (allowed) {
            expect(attempt(from, to, kind).state).toBe(to);
          } else {
            const code = listed ? "FORBIDDEN" : "ORDER_INVALID_STATE";
            expect(() => attempt(from, to, kind), `${from}>${to}:${kind}`).toThrow(expect.objectContaining({ code }));
          }
        }
      }
    });
  }

  it("records the event and leaves the given order unchanged", () => {
    const order = makeOrder({ state: "consent_granted" });
    const before = structuredClone(order);
    const next = transitionOrder(order, { to: "accepted", actor: { kind: "seller", id: "shop.example" }, at: NOW, note: "On it." });
    expect(order).toEqual(before);
    expect(next.updatedAt).toBe(NOW);
    expect(next.events).toEqual([
      ...before.events,
      { state: "accepted", at: NOW, actor: { kind: "seller", id: "shop.example" }, note: "On it." },
    ]);
  });
});

describe("order deadlines", () => {
  const deadlines = {
    acceptBy: "2027-01-02T00:00:00.000Z",
    fulfillBy: "2027-01-04T00:00:00.000Z",
    reviewBy: "2027-01-05T00:00:00.000Z",
  };
  const cases: Array<[OrderState, string, OrderState]> = [
    ["quoted", "2027-01-01T00:15:00.000Z", "expired"],
    ["consent_requested", "2027-01-01T00:15:00.000Z", "expired"],
    ["consent_granted", deadlines.acceptBy, "expired"],
    ["accepted", deadlines.fulfillBy, "expired"],
    ["fulfilled", deadlines.reviewBy, "completed"],
  ];
  for (const [state, deadline, to] of cases) {
    it(`moves ${state} to ${to} exactly at its deadline`, () => {
      const order = makeOrder({ state, ...deadlines });
      const justBefore = new Date(Date.parse(deadline) - 1).toISOString();
      expect(dueTransition(order, justBefore)).toBeUndefined();
      expect(dueTransition(order, deadline)).toMatchObject({ to });
    });
  }

  it("has no deadline for a dispute or a final state", () => {
    for (const state of ["completed", "declined", "canceled", "expired", "disputed"] as const) {
      expect(dueTransition(makeOrder({ state, ...deadlines }), "2030-01-01T00:00:00.000Z")).toBeUndefined();
    }
  });
});
