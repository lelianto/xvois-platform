import type { Offer } from "@xvois/compiler";
import type { Order, OrderActor, OrderState } from "@xvois/commerce";
import { redactText, XvoisError, type XvoisErrorCode } from "@xvois/shared";
import { z } from "zod";
import { A2A_ERROR, type A2aTask, type A2aTaskState } from "./a2a.js";
import { A2aRpcError, defineA2aAction, taskNotFound, type A2aActionSet, type A2aCall, type A2aCallContext } from "./a2a-server.js";

/** The part of `OrderService` that a buyer reaches over A2A. An `OrderService` instance fits as it is. */
export interface A2aOrderPort {
  place(input: {
    buyerId: string;
    idempotencyKey: string;
    quote: unknown;
    mandateId?: string;
  }): Promise<{ order: Order; created: boolean; approvalUrl?: string }>;
  get(input: { orderId: string; actor: OrderActor }): Promise<Order>;
  act(input: { orderId: string; actor: OrderActor; action: "complete" | "dispute" | "cancel"; note?: string }): Promise<Order>;
}

export interface CommerceActionsOptions {
  listOffers(input: { seller?: string }): Promise<Offer[]>;
  requestQuote(input: { seller: string; offerId: string; request?: Record<string, unknown> }): Promise<Order["quote"]>;
  orders: A2aOrderPort;
  /** Finds the buyer for `Authorization: Bearer <buyer key>`. */
  findBuyer(buyerKey: string): Promise<{ id: string } | undefined>;
  /** Order actions are refused while this is false. */
  ordersEnabled: boolean | (() => boolean);
}

const TASK_STATUS = {
  quoted: ["TASK_STATE_SUBMITTED", "The quote is ready. No order was placed yet."],
  consent_requested: ["TASK_STATE_INPUT_REQUIRED", "A person must open the approval link before the seller sees this test order."],
  consent_granted: ["TASK_STATE_SUBMITTED", "Approved. Waiting for the seller to accept."],
  accepted: ["TASK_STATE_WORKING", "The seller accepted and is working on it."],
  fulfilled: ["TASK_STATE_INPUT_REQUIRED", "The seller delivered. Complete or dispute the order."],
  completed: ["TASK_STATE_COMPLETED", "The buyer confirmed the delivery."],
  declined: ["TASK_STATE_REJECTED", "The seller declined the order."],
  canceled: ["TASK_STATE_CANCELED", "The order was canceled."],
  expired: ["TASK_STATE_CANCELED", "The order ran out of time."],
  disputed: ["TASK_STATE_INPUT_REQUIRED", "The buyer disputed the delivery."],
} as const satisfies Record<OrderState, readonly [A2aTaskState, string]>;

export function orderStateToTaskState(state: OrderState): A2aTaskState {
  return TASK_STATUS[state][0];
}

/** Shows a test order as an A2A task. The task id and the context id are the order id. */
export function orderToTask(order: Order, approvalUrl?: string): A2aTask {
  const [state, text] = TASK_STATUS[order.state];
  return {
    id: order.id,
    contextId: order.id,
    status: {
      state,
      timestamp: order.updatedAt,
      message: {
        messageId: `${order.id}-${order.state}`,
        role: "ROLE_AGENT",
        taskId: order.id,
        contextId: order.id,
        parts: [{ text, mediaType: "text/plain" }],
      },
    },
    metadata: {
      xvois: {
        test: true,
        state: order.state,
        orderId: order.id,
        quoteId: order.quote.quoteId,
        ...(approvalUrl ? { approvalUrl } : {}),
        ...(order.receipt ? { receipt: order.receipt } : {}),
      },
    },
  };
}

/** Problems the caller can fix. Their messages are written for the caller. */
const CALLER_ERRORS: ReadonlySet<XvoisErrorCode> = new Set<XvoisErrorCode>([
  "NOT_FOUND",
  "VALIDATION_FAILED",
  "INVALID_ARGUMENTS",
  "OFFER_INVALID",
  "OFFER_STALE",
  "QUOTE_INVALID",
  "QUOTE_EXPIRED",
  "QUOTE_NOT_FIRM",
  "QUOTE_SIGNATURE_INVALID",
  "QUOTE_OFFER_MISMATCH",
  "QUOTE_TOTAL_MISMATCH",
  "QUOTE_REQUEST_INVALID",
  "QUOTE_OFFER_NOT_QUOTABLE",
  "OWNER_APPROVAL_INVALID",
  "IDEMPOTENCY_CONFLICT",
  "MANDATE_INVALID",
  "MANDATE_EXCEEDED",
]);

type Operation = "new" | "task" | "cancel";

/** Returns the error unchanged when it is not meant for the caller. The core then hides it. */
function toRpcError(error: unknown, operation: Operation): unknown {
  if (!(error instanceof XvoisError)) return error;
  const message = redactText(error.message);
  if (operation !== "new") {
    // The same answer for "missing" and "not yours", so order ids cannot be probed.
    if (error.code === "NOT_FOUND" || error.code === "FORBIDDEN") return taskNotFound();
    if (error.code === "ORDER_INVALID_STATE" || error.code === "ORDER_EXPIRED") {
      return new A2aRpcError(operation === "cancel" ? A2A_ERROR.taskNotCancelable : A2A_ERROR.unsupportedOperation, message, error.code);
    }
  }
  if (CALLER_ERRORS.has(error.code)) return new A2aRpcError(A2A_ERROR.invalidParams, message, error.code);
  if (error.code === "FORBIDDEN") return new A2aRpcError(A2A_ERROR.rejected, message, error.code, 403);
  if (error.code === "RATE_LIMITED") return new A2aRpcError(A2A_ERROR.rejected, message, error.code, 429);
  if (error.code === "STORE_CONFLICT") return new A2aRpcError(A2A_ERROR.rejected, "Busy. Send the same message again.", error.code, 503);
  return error;
}

/** Runs business logic and turns the problems a caller can fix into JSON-RPC errors. */
export async function guarded<T>(operation: Operation, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw toRpcError(error, operation);
  }
}

const seller = z.string().trim().min(1).max(253);
const id = z.string().trim().min(1).max(200);
const jsonObject = z.record(z.string(), z.unknown());

/**
 * The commerce actions of section 6 in `docs/architecture/commerce-contracts.md`. This layer checks
 * input, finds the buyer, and maps orders to tasks. Prices, quotes and order rules are injected.
 */
export function createCommerceActions(options: CommerceActionsOptions): A2aActionSet {
  async function buyer(context: A2aCallContext): Promise<OrderActor> {
    const enabled = typeof options.ordersEnabled === "function" ? options.ordersEnabled() : options.ordersEnabled;
    if (!enabled) throw new A2aRpcError(A2A_ERROR.unsupportedOperation, "Orders are turned off.", "ORDERS_DISABLED");
    const key = /^Bearer +(\S+)$/i.exec(context.header("authorization")?.trim() ?? "")?.[1];
    const found = key ? await options.findBuyer(key) : undefined;
    if (!found) {
      throw new A2aRpcError(A2A_ERROR.rejected, "Send a valid buyer key in Authorization: Bearer <key>.", "BUYER_KEY_REQUIRED", 401);
    }
    return { kind: "buyer", id: found.id };
  }

  /** The order id is both ids, so a different context cannot belong to this task. */
  function orderIdFrom(call: A2aCall): string {
    const orderId = call.taskId;
    if (orderId === undefined) throw taskNotFound();
    if (call.contextId !== undefined && call.contextId !== orderId) {
      throw new A2aRpcError(A2A_ERROR.invalidParams, "message.contextId does not belong to this task.", "CONTEXT_MISMATCH");
    }
    return orderId;
  }

  async function getTask(orderId: string, context: A2aCallContext): Promise<A2aTask> {
    const actor = await buyer(context);
    return orderToTask(await guarded("task", () => options.orders.get({ orderId, actor })));
  }

  const change = (action: "complete" | "dispute" | "cancel", name: string, description: string) =>
    defineA2aAction({
      id: `${action}_order`,
      name,
      description: `${description} Set message.taskId to the order.`,
      tags: ["commerce", "order", "test"],
      examples: [JSON.stringify({ action: `${action}_order`, reason: "<optional reason>" })],
      needsTask: true,
      input: z.strictObject({ reason: z.string().trim().min(1).max(500).optional() }),
      async run(input, call) {
        const orderId = orderIdFrom(call);
        const actor = await buyer(call);
        const order = await guarded("task", () =>
          options.orders.act({ orderId, actor, action, ...(input.reason ? { note: input.reason } : {}) }),
        );
        return { task: orderToTask(order) };
      },
    });

  return {
    actions: [
      defineA2aAction({
        id: "list_offers",
        name: "List offers",
        description: "List current offers, optionally for one seller domain. No key needed.",
        tags: ["commerce", "offers"],
        examples: [JSON.stringify({ action: "list_offers", seller: "shop.example" })],
        input: z.strictObject({ seller: seller.optional() }),
        async run(input) {
          return { data: { offers: await guarded("new", () => options.listOffers(input)) } };
        },
      }),
      defineA2aAction({
        id: "request_quote",
        name: "Request a quote",
        description: "Get a signed quote for one offer. No key needed.",
        tags: ["commerce", "quotes"],
        examples: [JSON.stringify({ action: "request_quote", seller: "shop.example", offerId: "<offer id>", request: {} })],
        input: z.strictObject({ seller, offerId: id, request: jsonObject.optional() }),
        async run(input) {
          return { data: { quote: await guarded("new", () => options.requestQuote(input)) } };
        },
      }),
      defineA2aAction({
        id: "place_order",
        name: "Place a test order",
        description:
          "Place a test order for a signed quote. No money moves. A person approves it, or a mandate does. Reuse messageId to retry safely.",
        tags: ["commerce", "order", "test"],
        examples: [JSON.stringify({ action: "place_order", quote: "<signed quote>", mandateId: "<optional>" })],
        input: z.strictObject({ quote: jsonObject, mandateId: id.optional() }),
        async run(input, call) {
          const actor = await buyer(call);
          if (call.contextId !== undefined) {
            throw new A2aRpcError(A2A_ERROR.invalidParams, "Leave out contextId. The order sets it.", "CONTEXT_NOT_ACCEPTED");
          }
          const placed = await guarded("new", () =>
            options.orders.place({
              buyerId: actor.id,
              idempotencyKey: call.messageId,
              quote: input.quote,
              ...(input.mandateId ? { mandateId: input.mandateId } : {}),
            }),
          );
          return { task: orderToTask(placed.order, placed.approvalUrl) };
        },
      }),
      defineA2aAction({
        id: "get_order",
        name: "Get a test order",
        description: "Read one of your test orders. Set message.taskId to the order.",
        tags: ["commerce", "order", "test"],
        examples: [JSON.stringify({ action: "get_order" })],
        needsTask: true,
        input: z.strictObject({}),
        async run(_input, call) {
          return { task: await getTask(orderIdFrom(call), call) };
        },
      }),
      change("complete", "Complete a test order", "Confirm the delivery."),
      change("dispute", "Dispute a test order", "Say that the delivery is wrong."),
      change("cancel", "Cancel a test order", "Cancel before the seller delivers."),
    ],
    getTask,
    async cancelTask(orderId, context) {
      const actor = await buyer(context);
      return orderToTask(await guarded("cancel", () => options.orders.act({ orderId, actor, action: "cancel" })));
    },
  };
}
