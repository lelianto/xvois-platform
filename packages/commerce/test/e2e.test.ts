import { createServer, request as httpRequest, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  MandateService,
  verifyOrderConsent,
  verifyReceipt,
  verifyStandardWebhook,
  WEBHOOK_RETRY_DELAYS_MS,
  WebhookDispatcher,
  type Order,
  type OrderActor,
  type OutboxRecord,
  type WebhookSender,
} from "../src/index.js";
import { BUYER, HUMAN, makeWorld, SELLER, tokenFrom, type World } from "./helpers.js";

const buyer: OrderActor = { kind: "buyer", id: BUYER };
const seller: OrderActor = { kind: "seller", id: SELLER };

/** Plain HTTP to the local receiver of this test. Production passes the guarded client from @xvois/shared. */
const sendLocal: WebhookSender = ({ url, method, headers, body, timeoutMs }) =>
  new Promise((resolve, reject) => {
    const request = httpRequest(url, { method, headers, timeout: timeoutMs }, (response) => {
      response.resume();
      response.once("end", () => resolve({ status: response.statusCode ?? 0 }));
    });
    request.once("timeout", () => request.destroy(new Error("timeout")));
    request.once("error", reject);
    request.end(body);
  });

interface Attempt {
  headers: IncomingHttpHeaders;
  body: string;
  verified: boolean;
  status: number;
}

const servers: Server[] = [];

/** Refuses the first two attempts of every event, and any request whose signature is wrong. */
async function startReceiver(world: World, secret: () => string): Promise<{ url: string; attempts: Attempt[] }> {
  const attempts: Attempt[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const verified = verifyStandardWebhook(body, request.headers, secret(), { now: world.clock.now() });
      const earlier = attempts.filter((attempt) => attempt.headers["webhook-id"] === request.headers["webhook-id"]).length;
      const status = !verified ? 401 : earlier < 2 ? 503 : 204;
      attempts.push({ headers: request.headers, body, verified, status });
      response.writeHead(status).end();
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/hooks`, attempts };
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
});

async function byHuman(world: World): Promise<Order> {
  const placed = await world.service.place({ buyerId: BUYER, idempotencyKey: "msg-1", quote: await world.quote() });
  expect(placed.order.state).toBe("consent_requested");
  return world.service.approve({
    orderId: placed.order.id,
    approvalToken: tokenFrom(placed.approvalUrl),
    decision: "approve",
    humanId: HUMAN,
  });
}

async function byMandate(world: World): Promise<Order> {
  const mandates = new MandateService({ store: world.store, now: world.clock.now, publicKeyFor: async () => world.personKey.publicKey });
  const { id } = await mandates.register({ mandate: await world.mandate(), humanId: HUMAN });
  const placed = await world.service.place({ buyerId: BUYER, idempotencyKey: "msg-1", quote: await world.quote(), mandateId: id });
  expect(placed.approvalUrl).toBeUndefined();
  return placed.order;
}

describe("from a signed quote to a receipt and its webhook", () => {
  it.each([
    ["a person", "human", byHuman],
    ["a mandate", "mandate", byMandate],
  ] as const)("works with consent by %s", async (_name, method, consent) => {
    const world = makeWorld();
    const dispatcher = new WebhookDispatcher({ store: world.store, now: world.clock.now, send: sendLocal, allowHttp: true });
    let secret = "";
    const receiver = await startReceiver(world, () => secret);
    ({ secret } = await dispatcher.registerEndpoint({ sellerDomain: SELLER, url: receiver.url }));

    const agreed = await consent(world);
    expect(agreed).toMatchObject({ state: "consent_granted", consent: { method } });
    expect(verifyOrderConsent(agreed, world.consentKey.publicKey)).toBe(true);
    await world.service.act({ orderId: agreed.id, actor: seller, action: "accept" });
    await world.service.act({ orderId: agreed.id, actor: seller, action: "fulfill" });
    const order = await world.service.act({ orderId: agreed.id, actor: buyer, action: "complete" });

    const states = ["quoted", "consent_requested", "consent_granted", "accepted", "fulfilled", "completed"];
    expect(order.events.map((event) => event.state)).toEqual(states);
    expect(verifyReceipt(order.receipt as string, world.consentKey.publicKey)).toMatchObject({
      test: true,
      orderId: order.id,
      quoteId: "q_1",
      quoteHash: order.quoteHash,
      consentMethod: method,
      total: { amount: 100_000, currency: "IDR" },
    });

    expect(await dispatcher.dispatch()).toMatchObject({ attempted: 6, delivered: 0, retrying: 6 });
    world.clock.advance(WEBHOOK_RETRY_DELAYS_MS[0] as number);
    expect(await dispatcher.dispatch()).toMatchObject({ attempted: 6, delivered: 0, retrying: 6 });
    world.clock.advance(WEBHOOK_RETRY_DELAYS_MS[1] as number);
    expect(await dispatcher.dispatch()).toMatchObject({ attempted: 6, delivered: 6, retrying: 0 });

    const completed = receiver.attempts.filter((attempt) => JSON.parse(attempt.body).type === "order.completed");
    expect(completed.map((attempt) => attempt.status)).toEqual([503, 503, 204]);
    expect(completed.every((attempt) => attempt.verified)).toBe(true);
    expect(new Set(completed.map((attempt) => attempt.headers["webhook-id"])).size).toBe(1);
    expect(JSON.parse(completed[2]?.body as string).data).toEqual({
      orderId: order.id,
      sellerDomain: SELLER,
      state: "completed",
      quoteId: "q_1",
    });
    const outbox = await world.store.list<OutboxRecord>("outbox");
    expect(outbox.map((item) => [item.data.status, item.data.attempts])).toEqual(Array.from({ length: 6 }, () => ["delivered", 3]));
  });
});
