import type { Offer } from "@xvois/compiler";
import { ORDER_STATES, type Order, type OrderState } from "@xvois/commerce";
import { XvoisError } from "@xvois/shared";
import { describe, expect, it } from "vitest";
import { createCommerceActions, handleA2aRequest, orderStateToTaskState, type A2aTask, type CommerceActionsOptions } from "../src/index.js";

const NOW = "2026-01-01T00:00:00.000Z";
const QUOTE = { quoteId: "q-1" } as Order["quote"];

function order(state: OrderState, extra: Partial<Order> = {}): Order {
  return { id: "order-1", test: true, buyerId: "buyer-1", quote: QUOTE, state, updatedAt: NOW, ...extra } as Order;
}

function setup(overrides: Partial<CommerceActionsOptions> = {}, orders: Partial<CommerceActionsOptions["orders"]> = {}) {
  const calls: Array<[string, unknown]> = [];
  const record =
    <I, O>(name: string, result: O) =>
    async (input: I): Promise<O> => {
      calls.push([name, input]);
      return result;
    };
  const actions = createCommerceActions({
    listOffers: record("listOffers", [{ id: "o1" } as Offer]),
    requestQuote: record("requestQuote", QUOTE),
    findBuyer: async (key) => (key === "key-1" ? { id: "buyer-1" } : undefined),
    ordersEnabled: true,
    ...overrides,
    orders: {
      place: record("place", { order: order("consent_requested"), created: true, approvalUrl: "https://xvois.com/approve/t" }),
      get: record("get", order("completed", { receipt: "r.s" })),
      act: record("act", order("canceled")),
      ...orders,
    },
  });
  const rpc = async (method: string, params: unknown, key: string | null = "key-1") => {
    const result = await handleA2aRequest({
      body: { jsonrpc: "2.0", id: 1, method, params },
      headers: { "content-type": "application/json", "a2a-version": "1.0", ...(key ? { authorization: `Bearer ${key}` } : {}) },
      actions,
    });
    return { status: result.status, result: result.body?.result, error: result.body?.error };
  };
  const send = (data: Record<string, unknown>, message: Record<string, unknown> = {}, key?: string | null) =>
    rpc("SendMessage", { message: { messageId: "m1", role: "ROLE_USER", parts: [{ data }], ...message } }, key);
  return { actions, calls, rpc, send };
}

const fails = (code: ConstructorParameters<typeof XvoisError>[0]) => () => Promise.reject(new XvoisError(code, `${code} happened`));

describe("A2A commerce actions", () => {
  it("offers every action of the contract", () => {
    expect(setup().actions.actions.map((action) => action.id)).toEqual([
      "list_offers",
      "request_quote",
      "place_order",
      "get_order",
      "complete_order",
      "dispute_order",
      "cancel_order",
    ]);
  });

  it("maps every order state as the contract says", () => {
    expect(Object.fromEntries(ORDER_STATES.map((state) => [state, orderStateToTaskState(state)]))).toEqual({
      quoted: "TASK_STATE_SUBMITTED",
      consent_requested: "TASK_STATE_INPUT_REQUIRED",
      consent_granted: "TASK_STATE_SUBMITTED",
      accepted: "TASK_STATE_WORKING",
      fulfilled: "TASK_STATE_INPUT_REQUIRED",
      completed: "TASK_STATE_COMPLETED",
      declined: "TASK_STATE_REJECTED",
      canceled: "TASK_STATE_CANCELED",
      expired: "TASK_STATE_CANCELED",
      disputed: "TASK_STATE_INPUT_REQUIRED",
    });
  });

  it("reads offers and quotes without a key, even while orders are off", async () => {
    const { calls, send } = setup({ ordersEnabled: false });
    expect((await send({ action: "list_offers", seller: "acmemail.example" }, { contextId: "c" }, null)).result).toMatchObject({
      message: { role: "ROLE_AGENT", contextId: "c", parts: [{ data: { offers: [{ id: "o1" }] }, mediaType: "application/json" }] },
    });
    const quoted = await send({ action: "request_quote", seller: "acmemail.example", offerId: "o1", request: { quantity: 2 } }, {}, null);
    expect(quoted.result).toMatchObject({ message: { parts: [{ data: { quote: QUOTE } }] } });
    expect(calls).toEqual([
      ["listOffers", { seller: "acmemail.example" }],
      ["requestQuote", { seller: "acmemail.example", offerId: "o1", request: { quantity: 2 } }],
    ]);
  });

  it("places an order with the messageId as the idempotency key and the buyer from the key", async () => {
    const { calls, send } = setup();
    const { result } = await send({ action: "place_order", quote: QUOTE, mandateId: "md-1" }, { messageId: "buy-1" });
    expect(calls).toEqual([["place", { buyerId: "buyer-1", idempotencyKey: "buy-1", quote: QUOTE, mandateId: "md-1" }]]);
    const { task } = result as { task: A2aTask };
    expect(task).toMatchObject({ id: "order-1", contextId: "order-1", status: { state: "TASK_STATE_INPUT_REQUIRED", timestamp: NOW } });
    expect(task.metadata).toEqual({
      xvois: { test: true, state: "consent_requested", orderId: "order-1", quoteId: "q-1", approvalUrl: "https://xvois.com/approve/t" },
    });
  });

  it("reads and changes an order through its task", async () => {
    const { calls, rpc, send } = setup();
    const actor = { kind: "buyer", id: "buyer-1" };
    const task = { taskId: "order-1" };
    expect((await send({ action: "get_order" }, { ...task, contextId: "order-1" })).result).toMatchObject({
      task: { status: { state: "TASK_STATE_COMPLETED" }, metadata: { xvois: { receipt: "r.s" } } },
    });
    await send({ action: "complete_order" }, task);
    await send({ action: "dispute_order", reason: "Wrong size" }, task);
    await send({ action: "cancel_order" }, task);
    expect((await rpc("GetTask", { id: "order-1" })).result).toMatchObject({ id: "order-1" });
    expect((await rpc("CancelTask", { id: "order-1" })).result).toMatchObject({ status: { state: "TASK_STATE_CANCELED" } });
    expect(calls).toEqual([
      ["get", { orderId: "order-1", actor }],
      ["act", { orderId: "order-1", actor, action: "complete" }],
      ["act", { orderId: "order-1", actor, action: "dispute", note: "Wrong size" }],
      ["act", { orderId: "order-1", actor, action: "cancel" }],
      ["get", { orderId: "order-1", actor }],
      ["act", { orderId: "order-1", actor, action: "cancel" }],
    ]);
  });

  it("refuses order actions when they are off or the buyer key is missing or wrong", async () => {
    const off = setup({ ordersEnabled: () => false });
    const on = setup();
    for (const { rpc, send, code, status, keys } of [
      { ...off, code: -32004, status: 200, keys: ["key-1"] },
      { ...on, code: -32000, status: 401, keys: [null, "wrong"] },
    ]) {
      for (const key of keys) {
        for (const attempt of [
          send({ action: "place_order", quote: QUOTE }, {}, key),
          send({ action: "get_order" }, { taskId: "order-1" }, key),
          send({ action: "cancel_order" }, { taskId: "order-1" }, key),
          rpc("GetTask", { id: "order-1" }, key),
          rpc("CancelTask", { id: "order-1" }, key),
        ]) {
          expect(await attempt).toMatchObject({ status, error: { code } });
        }
      }
    }
    expect([...off.calls, ...on.calls]).toEqual([]);
  });

  it("checks the fields of each action before any business code runs", async () => {
    const { calls, send } = setup();
    for (const data of [
      { action: "list_offers", seler: "typo.com" },
      { action: "list_offers", seller: 5 },
      { action: "request_quote", seller: "acmemail.example" },
      { action: "request_quote", seller: "acmemail.example", offerId: "o1", request: "two" },
      { action: "place_order" },
      { action: "place_order", quote: "q" },
      { action: "place_order", quote: QUOTE, buyerId: "someone-else" },
      { action: "get_order" },
    ]) {
      expect((await send(data)).error?.code).toBe(-32602);
    }
    expect((await send({ action: "dispute_order", reason: "x".repeat(501) }, { taskId: "order-1" })).error?.code).toBe(-32602);
    expect((await send({ action: "get_order" }, { taskId: "order-1", contextId: "other" })).error?.code).toBe(-32602);
    expect((await send({ action: "place_order", quote: QUOTE }, { contextId: "mine" })).error?.code).toBe(-32602);
    expect(calls).toEqual([]);
  });

  it("maps business errors without revealing other buyers' orders or internal faults", async () => {
    const act = async (code: Parameters<typeof fails>[0]) => {
      const { rpc, send } = setup({}, { act: fails(code), get: fails(code) });
      return {
        get: (await rpc("GetTask", { id: "x" })).error,
        message: (await send({ action: "complete_order" }, { taskId: "x" })).error,
        cancel: (await rpc("CancelTask", { id: "x" })).error,
      };
    };
    expect((await act("NOT_FOUND")).get).toEqual((await act("FORBIDDEN")).get);
    expect((await act("FORBIDDEN")).get?.code).toBe(-32001);
    expect((await act("ORDER_INVALID_STATE")).message?.code).toBe(-32004);
    expect((await act("ORDER_INVALID_STATE")).cancel?.code).toBe(-32002);
    expect((await act("CONFIG_ERROR")).message).toEqual({ code: -32603, message: "Internal error." });

    const place = async (code: Parameters<typeof fails>[0]) =>
      await setup({}, { place: fails(code) }).send({ action: "place_order", quote: QUOTE });
    expect(await place("IDEMPOTENCY_CONFLICT")).toMatchObject({
      status: 200,
      error: { code: -32602, message: "IDEMPOTENCY_CONFLICT happened", data: [{ reason: "IDEMPOTENCY_CONFLICT" }] },
    });
    expect(await place("QUOTE_EXPIRED")).toMatchObject({ error: { code: -32602 } });
    expect(await place("RATE_LIMITED")).toMatchObject({ status: 429, error: { code: -32000 } });
    expect(await place("STORE_CONFLICT")).toMatchObject({ status: 503, error: { code: -32000 } });
  });
});
