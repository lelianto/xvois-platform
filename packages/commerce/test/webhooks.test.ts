import { afterEach, describe, expect, it, vi } from "vitest";
import {
  outboxRecords,
  signStandardWebhook,
  verifyStandardWebhook,
  WEBHOOK_RETRY_DELAYS_MS,
  WebhookDispatcher,
  type OutboxRecord,
  type WebhookRequest,
  type WebhookSender,
} from "../src/index.js";
import { DAY, makeOrder, makeWorld, MINUTE, SELLER, START } from "./helpers.js";

const URL_OK = "https://hooks.shop.example/xvois";

async function setup(send: WebhookSender) {
  const { store, clock } = makeWorld();
  const dispatcher = new WebhookDispatcher({ store, now: clock.now, send });
  const { secret } = await dispatcher.registerEndpoint({ sellerDomain: SELLER, url: URL_OK });
  const add = async (id = "b".repeat(64), sellerDomain = SELLER) => {
    const [item] = outboxRecords(makeOrder({ id, sellerDomain }));
    if (!item) throw new Error("No event.");
    await store.transaction(async (tx) => tx.set("outbox", item.id, item.record));
    return item.id;
  };
  const read = async (id: string) => (await store.get<OutboxRecord>("outbox", id)) as OutboxRecord;
  return { store, clock, dispatcher, secret, add, read };
}

afterEach(() => vi.unstubAllGlobals());

describe("Standard Webhooks signature", () => {
  it("matches the published example", () => {
    const headers = signStandardWebhook('{"test": 2432232314}', "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", {
      id: "msg_p5jXN8AQM9LWM0D4loKWxJek",
      timestamp: 1614265330,
    });
    expect(headers).toEqual({
      "webhook-id": "msg_p5jXN8AQM9LWM0D4loKWxJek",
      "webhook-timestamp": "1614265330",
      "webhook-signature": "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
    });
  });

  it("verifies only the same body, id, time, and secret, inside the time window", () => {
    const secret = `whsec_${Buffer.alloc(32, 1).toString("base64")}`;
    const now = "2027-01-01T00:00:00.000Z";
    const timestamp = Date.parse(now) / 1000;
    const headers = signStandardWebhook("{}", secret, { id: "evt_1", timestamp });
    const verify = (body: string, changed: Record<string, string> = {}, key = secret, at = now) =>
      verifyStandardWebhook(body, { ...headers, ...changed }, key, { now: at });
    expect(verify("{}")).toBe(true);
    expect(verify("{}", { "webhook-signature": `v1,AAAA v2,x ${headers["webhook-signature"]}` })).toBe(true);
    expect(verify("{ }")).toBe(false);
    expect(verify("{}", { "webhook-id": "evt_2" })).toBe(false);
    expect(verify("{}", { "webhook-timestamp": String(timestamp + 1) })).toBe(false);
    expect(verify("{}", { "webhook-signature": "" })).toBe(false);
    expect(verify("{}", {}, `whsec_${Buffer.alloc(32, 2).toString("base64")}`)).toBe(false);
    expect(verify("{}", {}, secret, "2027-01-01T00:05:01.000Z")).toBe(false);
  });

  it("refuses a secret that is empty or not base64", () => {
    for (const secret of ["", "whsec_", "whsec_***", "plain"]) {
      expect(() => signStandardWebhook("{}", secret, { id: "a", timestamp: 1 })).toThrow(expect.objectContaining({ code: "CONFIG_ERROR" }));
    }
  });
});

describe("WebhookDispatcher", () => {
  it("needs a sender and never falls back to fetch", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const { store } = makeWorld();
    expect(() => new WebhookDispatcher({ store } as never)).toThrow(expect.objectContaining({ code: "CONFIG_ERROR" }));
    const { dispatcher, add } = await setup(async () => ({ status: 200 }));
    await add();
    await dispatcher.dispatch();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("sends the event of the contract with a valid signature", async () => {
    const sent: WebhookRequest[] = [];
    const { dispatcher, add, read, secret } = await setup(async (request) => {
      sent.push(request);
      return { status: 204 };
    });
    const id = await add();
    expect(await dispatcher.dispatch()).toEqual({ attempted: 1, delivered: 1, retrying: 0, failed: 0, skipped: 0 });
    const [request] = sent as [WebhookRequest];
    expect(request).toMatchObject({ url: URL_OK, method: "POST", headers: { "content-type": "application/json", "webhook-id": id } });
    expect(verifyStandardWebhook(request.body, request.headers, secret, { now: START })).toBe(true);
    expect(JSON.parse(request.body)).toEqual({
      id,
      type: "order.quoted",
      at: START,
      test: true,
      data: { orderId: "b".repeat(64), sellerDomain: SELLER, state: "quoted", quoteId: "q_1" },
    });
    expect(await read(id)).toMatchObject({ status: "delivered", attempts: 1 });
    expect((await dispatcher.dispatch()).attempted).toBe(0);
  });

  it("retries with growing delays, one id, and a fresh timestamp, then gives up", async () => {
    const sent: WebhookRequest[] = [];
    const { dispatcher, add, read, clock } = await setup(async (request) => {
      sent.push(request);
      if (sent.length % 2) throw new Error("connect ECONNREFUSED Bearer abcdefghijklmnop");
      return { status: 500 };
    });
    const id = await add();
    for (const delay of WEBHOOK_RETRY_DELAYS_MS) {
      expect(await dispatcher.dispatch()).toMatchObject({ attempted: 1, retrying: 1 });
      clock.advance(delay - 1);
      expect((await dispatcher.dispatch()).attempted).toBe(0);
      clock.advance(1);
    }
    expect((await read(id)).lastError).not.toContain("abcdefghijklmnop");
    expect(await dispatcher.dispatch()).toMatchObject({ attempted: 1, failed: 1 });
    clock.advance(30 * DAY);
    expect((await dispatcher.dispatch()).attempted).toBe(0);
    expect(await read(id)).toMatchObject({ status: "failed", attempts: WEBHOOK_RETRY_DELAYS_MS.length + 1 });
    expect(new Set(sent.map((request) => request.headers["webhook-id"]))).toEqual(new Set([id]));
    expect(new Set(sent.map((request) => request.body)).size).toBe(1);
    expect(new Set(sent.map((request) => request.headers["webhook-timestamp"])).size).toBe(sent.length);
    expect([...WEBHOOK_RETRY_DELAYS_MS].sort((a, b) => a - b)).toEqual([...WEBHOOK_RETRY_DELAYS_MS]);
  });

  it("counts a redirect as a failure", async () => {
    const { dispatcher, add } = await setup(async () => ({ status: 302 }));
    await add();
    expect(await dispatcher.dispatch()).toMatchObject({ delivered: 0, retrying: 1 });
  });

  it("does not send twice when two dispatchers run at once", async () => {
    let calls = 0;
    const { dispatcher, add } = await setup(async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      return { status: 200 };
    });
    await add();
    await Promise.all([dispatcher.dispatch(), dispatcher.dispatch(), dispatcher.dispatch()]);
    expect(calls).toBe(1);
  });

  it("tries again after a dispatcher died in the middle of a delivery", async () => {
    let hang = true;
    const { dispatcher, add, read, clock } = await setup(async () => (hang ? new Promise<never>(() => undefined) : { status: 200 }));
    const id = await add();
    void dispatcher.dispatch();
    await vi.waitFor(async () => expect((await read(id)).attempts).toBe(1));
    hang = false;
    expect((await dispatcher.dispatch()).attempted).toBe(0);
    clock.advance(MINUTE);
    expect(await dispatcher.dispatch()).toMatchObject({ delivered: 1 });
  });

  it("reaches due events behind many that still wait, and respects the limit", async () => {
    const seen: string[] = [];
    const { dispatcher, add, store } = await setup(async (request) => {
      seen.push(request.headers["webhook-id"] as string);
      return { status: 200 };
    });
    for (let index = 0; index < 120; index += 1) await add(String(index).padStart(64, "0").split("").reverse().join(""));
    const items = await store.list<OutboxRecord>("outbox", { limit: 500 });
    await store.transaction(async (tx) => {
      for (const { id, data } of items.slice(0, 115)) tx.set("outbox", id, { ...data, nextAttemptAt: "2027-02-01T00:00:00.000Z" });
    });
    expect((await dispatcher.dispatch(3)).delivered).toBe(3);
    expect((await dispatcher.dispatch()).delivered).toBe(2);
    expect(new Set(seen)).toEqual(new Set(items.slice(115).map((item) => item.id)));
  });

  it("delivers the other events when one record is broken, and reports the error", async () => {
    const { dispatcher, add, read, store } = await setup(async () => ({ status: 200 }));
    const broken = { status: "pending", nextAttemptAt: START, attempts: 0 };
    await store.transaction(async (tx) => tx.set("outbox", "a_broken", broken));
    const id = await add();
    const original = store.transaction.bind(store);
    vi.spyOn(store, "transaction")
      .mockImplementationOnce(() => Promise.reject(new Error("bad record")))
      .mockImplementation(original);
    await expect(dispatcher.dispatch()).rejects.toThrow("bad record");
    expect((await read(id)).status).toBe("delivered");
  });

  it("skips events of a seller without an active endpoint", async () => {
    const send = vi.fn(async () => ({ status: 200 }));
    const { dispatcher, add, read } = await setup(send);
    const stranger = await add("c".repeat(64), "other.example");
    expect(await dispatcher.dispatch()).toMatchObject({ attempted: 0, skipped: 1 });
    await dispatcher.removeEndpoint({ sellerDomain: SELLER });
    const own = await add();
    expect(await dispatcher.dispatch()).toMatchObject({ attempted: 0, skipped: 1 });
    expect([(await read(stranger)).status, (await read(own)).status]).toEqual(["skipped", "skipped"]);
    expect(send).not.toHaveBeenCalled();
  });

  it("accepts only https endpoints without credentials, unless a test allows http", async () => {
    const { dispatcher, store } = await setup(async () => ({ status: 200 }));
    for (const url of ["http://shop.example/", "https://user:pass@shop.example/", "ftp://shop.example/", "nope"]) {
      await expect(dispatcher.registerEndpoint({ sellerDomain: SELLER, url })).rejects.toMatchObject({ code: "INVALID_URL" });
    }
    const local = new WebhookDispatcher({ store, send: async () => ({ status: 200 }), allowHttp: true });
    const { secret } = await local.registerEndpoint({ sellerDomain: SELLER, url: "http://127.0.0.1:1/" });
    expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
  });
});
