import { describe, expect, it, vi } from "vitest";
import { MandateService, verifyOrderConsent, verifyReceipt, type Order, type OrderActor } from "../src/index.js";
import { hashQuote, verifyCompact } from "@xvois/trust";
import { BUYER, DAY, HOUR, HUMAN, makeWorld, MINUTE, SELLER, START, tokenFrom, type World } from "./helpers.js";

const buyer: OrderActor = { kind: "buyer", id: BUYER };
const seller: OrderActor = { kind: "seller", id: SELLER };

async function placeOne(world: World, key = "key-1", quoteId = "q_1") {
  return world.service.place({ buyerId: BUYER, idempotencyKey: key, quote: await world.quote({ quoteId }) });
}

async function granted(world: World): Promise<Order> {
  const { order, approvalUrl } = await placeOne(world);
  return world.service.approve({ orderId: order.id, approvalToken: tokenFrom(approvalUrl), decision: "approve", humanId: HUMAN });
}

async function fulfilled(world: World): Promise<Order> {
  const { id } = await granted(world);
  await world.service.act({ orderId: id, actor: seller, action: "accept" });
  return world.service.act({ orderId: id, actor: seller, action: "fulfill" });
}

async function withMandate(world: World, overrides: Parameters<World["mandate"]>[0] = {}) {
  const mandates = new MandateService({
    store: world.store,
    now: world.clock.now,
    publicKeyFor: async () => world.personKey.publicKey,
  });
  const mandate = await mandates.register({ mandate: await world.mandate(overrides), humanId: HUMAN });
  let count = 0;
  const place = async (total: number, extra: object = {}) => {
    count += 1;
    const key = `m-${count}`;
    const quote = await world.quote({ total, quoteId: `q_${key}`, ...extra });
    return world.service.place({ buyerId: BUYER, idempotencyKey: key, quote, mandateId: mandate.id });
  };
  const used = async (period: string) => (await world.store.get<{ amount: number }>("mandate_usage", `${mandate.id}:${period}`))?.amount;
  return { mandates, mandate, place, used };
}

describe("placing an order", () => {
  it("creates a test order that waits for a person", async () => {
    const world = makeWorld();
    const quote = await world.quote();
    const { order, created, approvalUrl } = await world.service.place({ buyerId: BUYER, idempotencyKey: "key-1", quote });
    expect(created).toBe(true);
    expect(order).toMatchObject({
      test: true,
      buyerId: BUYER,
      sellerDomain: SELLER,
      state: "consent_requested",
      quoteHash: hashQuote(quote),
    });
    expect(order.id).toMatch(/^[a-f0-9]{64}$/);
    expect(order.consent).toBeUndefined();
    expect(order.deleteAfter).toBe("2027-01-08T00:00:00.000Z");
    expect(order.events.map((event) => event.state)).toEqual(["quoted", "consent_requested"]);
    expect(approvalUrl).toMatch(new RegExp(`^https://xvois\\.example/orders/${order.id}#token=[A-Za-z0-9_-]{43}$`));
  });

  it("creates one order for ten simultaneous calls with one key", async () => {
    const world = makeWorld();
    const quote = await world.quote();
    const results = await Promise.all(
      Array.from({ length: 10 }, () => world.service.place({ buyerId: BUYER, idempotencyKey: "key-1", quote })),
    );
    expect(results.filter((result) => result.created)).toHaveLength(1);
    expect(new Set(results.map((result) => result.order.id)).size).toBe(1);
    expect(await world.store.list("orders")).toHaveLength(1);
    expect(await world.store.list("outbox")).toHaveLength(2);
  });

  it("refuses the same key with another quote or another mandate", async () => {
    const world = makeWorld();
    const quote = await world.quote();
    await world.service.place({ buyerId: BUYER, idempotencyKey: "key-1", quote });
    const other = await world.quote({ quoteId: "q_2" });
    const calls = [{ quote: other }, { quote, mandateId: "mandate-1" }, { quote: { ...quote, conditions: ["changed"] } }];
    for (const call of calls) {
      await expect(world.service.place({ buyerId: BUYER, idempotencyKey: "key-1", ...call })).rejects.toMatchObject({
        code: "IDEMPOTENCY_CONFLICT",
      });
    }
  });

  it("creates one order when simultaneous calls disagree about the content", async () => {
    const world = makeWorld();
    const quotes = await Promise.all(["q_1", "q_2"].map((quoteId) => world.quote({ quoteId })));
    const results = await Promise.allSettled(quotes.map((quote) => world.service.place({ buyerId: BUYER, idempotencyKey: "k", quote })));
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(await world.store.list("orders")).toHaveLength(1);
  });

  it("keeps buyers with the same key apart", async () => {
    const world = makeWorld();
    const quote = await world.quote();
    const first = await world.service.place({ buyerId: "a", idempotencyKey: "k", quote });
    const second = await world.service.place({ buyerId: "b", idempotencyKey: "k", quote });
    expect(second.created).toBe(true);
    expect(second.order.id).not.toBe(first.order.id);
  });

  it("answers a repeated call after the quote expired with the order it made", async () => {
    const world = makeWorld();
    const quote = await world.quote();
    const first = await world.service.place({ buyerId: BUYER, idempotencyKey: "k", quote });
    world.clock.advance(HOUR);
    const again = await world.service.place({ buyerId: BUYER, idempotencyKey: "k", quote });
    expect(again).toMatchObject({ created: false, order: { id: first.order.id, state: "expired" } });
    expect(again.approvalUrl).toBeUndefined();
  });

  it("refuses a quote that is forged, expired, or not firm", async () => {
    const world = makeWorld();
    const quote = await world.quote();
    const totals = { ...quote.totals, total: { amount: 1, currency: "IDR" } };
    const place = (value: unknown) => world.service.place({ buyerId: BUYER, idempotencyKey: "k", quote: value });
    await expect(place({ ...quote, totals })).rejects.toMatchObject({ code: "QUOTE_SIGNATURE_INVALID" });
    await expect(place(await world.quote({ priceBasis: "indicative" }))).rejects.toMatchObject({ code: "QUOTE_NOT_FIRM" });
    for (const junk of [null, undefined, "", 7, {}]) await expect(place(junk)).rejects.toMatchObject({ code: "QUOTE_SIGNATURE_INVALID" });
    expect(await world.store.list("orders")).toEqual([]);
  });

  it("checks expiry and the total itself, whatever the verifier let through", async () => {
    const world = makeWorld({ verifyQuote: async (quote) => quote as never });
    const quote = await world.quote();
    const free = await world.quote({ total: 0 });
    const place = (value: unknown) => world.service.place({ buyerId: BUYER, idempotencyKey: "k", quote: value });
    await expect(place(free)).rejects.toMatchObject({ code: "QUOTE_INVALID" });
    world.clock.set(quote.validUntil);
    await expect(place(quote)).rejects.toMatchObject({ code: "QUOTE_EXPIRED" });
  });

  it("reports a verifier that breaks as an invalid quote", async () => {
    const world = makeWorld({ verifyQuote: async () => Promise.reject(new Error("socket detail")) });
    await expect(placeOne(world)).rejects.toMatchObject({ code: "QUOTE_INVALID", message: expect.not.stringContaining("socket") });
  });

  it("refuses an empty buyer and an unusable key", async () => {
    const world = makeWorld();
    const quote = await world.quote();
    for (const idempotencyKey of ["", "a:b", "x".repeat(201)]) {
      await expect(world.service.place({ buyerId: BUYER, idempotencyKey, quote })).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
    }
    await expect(world.service.place({ buyerId: "", idempotencyKey: "k", quote })).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  });
});

describe("consent by a person", () => {
  it("binds consent to the quote, so it cannot serve another one", async () => {
    const world = makeWorld();
    const order = await granted(world);
    expect(order).toMatchObject({ state: "consent_granted", consent: { method: "human", quoteId: "q_1", quoteHash: order.quoteHash } });
    expect(verifyOrderConsent(order, world.consentKey.publicKey)).toBe(true);
    expect(verifyOrderConsent(order, world.sellerKey.publicKey)).toBe(false);

    const otherQuote = await world.quote({ quoteId: "q_2" });
    expect(verifyOrderConsent({ ...order, quote: otherQuote }, world.consentKey.publicKey)).toBe(false);
    const samePriceId = await world.quote({ total: 100_001 });
    expect(verifyOrderConsent({ ...order, quote: samePriceId }, world.consentKey.publicKey)).toBe(false);
    expect(verifyOrderConsent({ ...order, id: "0".repeat(64) }, world.consentKey.publicKey)).toBe(false);
  });

  it("does not let a seller accept when the stored quote no longer matches the consent", async () => {
    const world = makeWorld();
    const { id } = await granted(world);
    const quote = await world.quote({ quoteId: "q_2" });
    const stored = await world.store.get("orders", id);
    await world.store.transaction(async (tx) => tx.set("orders", id, { ...stored, quote }));
    await expect(world.service.act({ orderId: id, actor: seller, action: "accept" })).rejects.toMatchObject({ code: "CONSENT_INVALID" });
  });

  it("stores the link token only as a hash and never returns it with an order", async () => {
    const world = makeWorld();
    const { order, approvalUrl } = await placeOne(world);
    const token = tokenFrom(approvalUrl);
    const everything = JSON.stringify([await world.store.list("orders"), await world.store.list("outbox")]);
    expect(everything).not.toContain(token);
    expect(order).not.toHaveProperty("approvals");
    expect(await world.service.get({ orderId: order.id, actor: buyer })).not.toHaveProperty("approvals");
  });

  it("uses a link once, even when opened many times at once", async () => {
    const world = makeWorld();
    const { order, approvalUrl } = await placeOne(world);
    const input = { orderId: order.id, approvalToken: tokenFrom(approvalUrl), decision: "approve" as const, humanId: HUMAN };
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => world.service.approve(input)));
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    await expect(world.service.approve(input)).rejects.toMatchObject({ code: "CONSENT_INVALID" });
  });

  it("gives a retry a new working link, and one use ends every link of the order", async () => {
    const world = makeWorld();
    const quote = await world.quote();
    const place = () => world.service.place({ buyerId: BUYER, idempotencyKey: "k", quote });
    const tokens = [await place(), await place()].map((result) => tokenFrom(result.approvalUrl));
    expect(new Set(tokens).size).toBe(2);
    const orderId = (await place()).order.id;
    await world.service.approve({ orderId, approvalToken: tokens[1] as string, decision: "approve", humanId: HUMAN });
    await expect(
      world.service.approve({ orderId, approvalToken: tokens[0] as string, decision: "deny", humanId: HUMAN }),
    ).rejects.toMatchObject({ code: "CONSENT_INVALID" });
  });

  it("refuses a wrong token, a token of another order, and an expired link", async () => {
    const world = makeWorld();
    const quote = await world.quote({ ttlMs: 2 * HOUR });
    const { order, approvalUrl } = await world.service.place({ buyerId: BUYER, idempotencyKey: "k", quote });
    const other = await placeOne(world, "key-2", "q_2");
    const approve = (approvalToken: string) =>
      world.service.approve({ orderId: order.id, approvalToken, decision: "approve", humanId: HUMAN });
    await expect(approve("wrong")).rejects.toMatchObject({ code: "CONSENT_INVALID" });
    await expect(approve("")).rejects.toMatchObject({ code: "CONSENT_INVALID" });
    await expect(approve(tokenFrom(other.approvalUrl))).rejects.toMatchObject({ code: "CONSENT_INVALID" });
    world.clock.advance(30 * MINUTE);
    await expect(approve(tokenFrom(approvalUrl))).rejects.toMatchObject({ code: "CONSENT_EXPIRED" });
    const retry = await world.service.place({ buyerId: BUYER, idempotencyKey: "k", quote });
    expect((await approve(tokenFrom(retry.approvalUrl))).state).toBe("consent_granted");
  });

  it("does not accept consent after the quote expired", async () => {
    const world = makeWorld();
    const { order, approvalUrl } = await placeOne(world);
    world.clock.advance(15 * MINUTE);
    await expect(
      world.service.approve({ orderId: order.id, approvalToken: tokenFrom(approvalUrl), decision: "approve", humanId: HUMAN }),
    ).rejects.toMatchObject({ code: "ORDER_EXPIRED" });
    expect(await world.store.get("orders", order.id)).toMatchObject({ state: "expired" });
  });

  it("never lets the buyer approve its own order", async () => {
    const world = makeWorld();
    const { order, approvalUrl } = await placeOne(world);
    const approvalToken = tokenFrom(approvalUrl);
    for (const humanId of [BUYER, ` ${BUYER.toUpperCase()} `, "", " "]) {
      await expect(world.service.approve({ orderId: order.id, approvalToken, decision: "approve", humanId })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    }
    expect((await world.service.get({ orderId: order.id, actor: buyer })).state).toBe("consent_requested");
  });

  it("cancels the order when the person refuses", async () => {
    const world = makeWorld();
    const { order, approvalUrl } = await placeOne(world);
    const denied = await world.service.approve({
      orderId: order.id,
      approvalToken: tokenFrom(approvalUrl),
      decision: "deny",
      humanId: HUMAN,
    });
    expect(denied.state).toBe("canceled");
    expect(denied.consent).toBeUndefined();
    expect(denied.events.at(-1)?.actor).toEqual({ kind: "human", id: HUMAN });
  });

  it("shows the order to the holder of a link without using the link up", async () => {
    const world = makeWorld();
    const { order, approvalUrl } = await placeOne(world);
    const approvalToken = tokenFrom(approvalUrl);
    expect(await world.service.getForApproval({ orderId: order.id, approvalToken })).toEqual(order);
    await expect(world.service.getForApproval({ orderId: order.id, approvalToken: "wrong" })).rejects.toMatchObject({
      code: "CONSENT_INVALID",
    });
    expect((await world.service.approve({ orderId: order.id, approvalToken, decision: "approve", humanId: HUMAN })).state).toBe(
      "consent_granted",
    );
  });
});

describe("acting on an order", () => {
  it("makes a signed receipt when the buyer completes the order", async () => {
    const world = makeWorld();
    const { id } = await fulfilled(world);
    const order = await world.service.act({ orderId: id, actor: buyer, action: "complete" });
    expect(order.state).toBe("completed");
    const receipt = verifyReceipt(order.receipt as string, world.consentKey.publicKey);
    expect(receipt).toMatchObject({
      test: true,
      orderId: id,
      quoteHash: order.quoteHash,
      sellerDomain: SELLER,
      total: { amount: 100_000 },
    });
    expect(() => verifyReceipt(order.consent?.token as string, world.consentKey.publicKey)).toThrow();
    expect(() => verifyReceipt(order.receipt as string, world.sellerKey.publicKey)).toThrow();
    expect(verifyCompact(order.consent?.token as string, world.consentKey.publicKey)).toMatchObject({
      valid: true,
      payload: { typ: "xvois-order-consent", keyId: "xvois-1", orderId: id },
    });
    expect(receipt).toMatchObject({ typ: "xvois-order-receipt", keyId: "xvois-1" });
  });

  it("lets the seller settle a dispute either way", async () => {
    for (const [action, state] of [
      ["resolve", "completed"],
      ["cancel", "canceled"],
    ] as const) {
      const world = makeWorld();
      const { id } = await fulfilled(world);
      await world.service.act({ orderId: id, actor: buyer, action: "dispute", note: "Not what I ordered." });
      await expect(world.service.act({ orderId: id, actor: buyer, action: "resolve" })).rejects.toMatchObject({ code: "FORBIDDEN" });
      const order = await world.service.act({ orderId: id, actor: seller, action });
      expect(order.state).toBe(state);
      expect(Boolean(order.receipt)).toBe(state === "completed");
    }
  });

  it("refuses the wrong side, the wrong time, and callers that are neither buyer nor seller", async () => {
    const world = makeWorld();
    const { id } = await granted(world);
    const act = (actor: OrderActor, action: "accept" | "complete" | "cancel" | "resolve") =>
      world.service.act({ orderId: id, actor, action });
    await expect(act(buyer, "accept")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(act(seller, "cancel")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(act(buyer, "complete")).rejects.toMatchObject({ code: "ORDER_INVALID_STATE" });
    await expect(act(seller, "resolve")).rejects.toMatchObject({ code: "ORDER_INVALID_STATE" });
    for (const kind of ["human", "system"] as const) {
      await expect(act({ kind, id: BUYER }, "cancel")).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(world.service.get({ orderId: id, actor: { kind, id: BUYER } })).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    await expect(act(seller, "toString" as never)).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  });

  it("hides orders from everyone but their buyer and seller", async () => {
    const world = makeWorld();
    const { id } = await granted(world);
    const strangers: OrderActor[] = [
      { kind: "buyer", id: "buyer-2" },
      { kind: "seller", id: "other.example" },
      { kind: "buyer", id: SELLER },
      { kind: "seller", id: BUYER },
    ];
    for (const actor of strangers) {
      await expect(world.service.get({ orderId: id, actor })).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(world.service.act({ orderId: id, actor, action: "cancel" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    for (const orderId of ["missing", "", "a/b", "..", "__x__", undefined as never]) {
      await expect(world.service.get({ orderId, actor: buyer })).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    expect((await world.service.get({ orderId: id, actor: seller })).id).toBe(id);
  });

  it("writes one outbox event per state in the same transaction as the order", async () => {
    const world = makeWorld();
    const { id } = await fulfilled(world);
    const outbox = await world.store.list<{ event: { type: string } }>("outbox");
    expect(outbox.map((item) => item.data.event.type).sort()).toEqual(
      ["accepted", "consent_granted", "consent_requested", "fulfilled", "quoted"].map((state) => `order.${state}`),
    );
    const transaction = world.store.transaction.bind(world.store);
    vi.spyOn(world.store, "transaction").mockImplementation((work) =>
      transaction(async (tx) => {
        await work(tx);
        throw new Error("commit failed");
      }),
    );
    await expect(world.service.act({ orderId: id, actor: buyer, action: "complete" })).rejects.toThrow("commit failed");
    expect(await world.store.get("orders", id)).toMatchObject({ state: "fulfilled" });
    expect(await world.store.list("outbox")).toHaveLength(5);
  });
});

describe("deadlines", () => {
  it("applies a passed deadline on read and saves it", async () => {
    const world = makeWorld();
    const { id } = await granted(world);
    world.clock.advance(DAY);
    expect((await world.service.get({ orderId: id, actor: seller })).state).toBe("expired");
    expect(await world.store.get("orders", id)).toMatchObject({ state: "expired" });
    await expect(world.service.act({ orderId: id, actor: seller, action: "accept" })).rejects.toMatchObject({
      code: "ORDER_INVALID_STATE",
    });
  });

  it("applies a passed deadline before an action and refuses the action", async () => {
    const world = makeWorld();
    const { id } = await granted(world);
    world.clock.advance(DAY);
    await expect(world.service.act({ orderId: id, actor: seller, action: "accept" })).rejects.toMatchObject({ code: "ORDER_EXPIRED" });
    expect(await world.store.get("orders", id)).toMatchObject({ state: "expired" });
  });

  it("completes with a receipt when the review period ends", async () => {
    const world = makeWorld();
    const { id, reviewBy } = await fulfilled(world);
    world.clock.set(reviewBy as string);
    await expect(world.service.act({ orderId: id, actor: buyer, action: "dispute" })).rejects.toMatchObject({
      code: "ORDER_INVALID_STATE",
    });
    const order = await world.service.get({ orderId: id, actor: buyer });
    expect(order.state).toBe("completed");
    expect(verifyReceipt(order.receipt as string, world.consentKey.publicKey).orderId).toBe(id);
  });
});

describe("sweep", () => {
  it("applies deadlines, then deletes orders and their events after 7 days", async () => {
    const world = makeWorld();
    await placeOne(world, "k1", "q_1");
    await placeOne(world, "k2", "q_2");
    expect(await world.service.sweep()).toEqual({ checked: 2, changed: 0, deleted: 0 });
    world.clock.advance(HOUR);
    expect(await world.service.sweep()).toEqual({ checked: 2, changed: 2, deleted: 0 });
    expect(await world.service.sweep()).toEqual({ checked: 2, changed: 0, deleted: 0 });
    world.clock.set("2027-01-08T00:00:00.000Z");
    expect(await world.service.sweep()).toEqual({ checked: 2, changed: 0, deleted: 2 });
    expect(await world.store.list("orders")).toEqual([]);
    expect(await world.store.list("outbox")).toEqual([]);
  });

  it("reaches every order over several limited runs", async () => {
    const world = makeWorld();
    for (let index = 0; index < 5; index += 1) await placeOne(world, `k${index}`, `q_${index}`);
    world.clock.advance(HOUR);
    const runs = [await world.service.sweep(2), await world.service.sweep(2), await world.service.sweep(2)];
    expect(runs.map((run) => run.changed)).toEqual([2, 2, 1]);
    expect((await world.service.sweep(2)).checked).toBe(2);
  });

  it("does not let one broken order block the others", async () => {
    const world = makeWorld();
    for (let index = 0; index < 3; index += 1) await placeOne(world, `k${index}`, `q_${index}`);
    const [first] = await world.store.list("orders");
    await world.store.transaction(async (tx) => tx.set("orders", first?.id as string, { state: "quoted" }));
    world.clock.advance(HOUR);
    await expect(world.service.sweep()).rejects.toThrow();
    const states = (await world.store.list<{ state: string }>("orders")).map((item) => item.data.state);
    expect(states.sort()).toEqual(["expired", "expired", "quoted"]);
  });

  it("treats an order past its deletion time as gone, even before a sweep", async () => {
    const world = makeWorld();
    const { order } = await placeOne(world);
    world.clock.advance(7 * DAY);
    await expect(world.service.get({ orderId: order.id, actor: buyer })).rejects.toMatchObject({ code: "NOT_FOUND" });
    const again = await placeOne(world);
    expect(again).toMatchObject({ created: true, order: { id: order.id, state: "consent_requested" } });
    expect(await world.store.list("outbox")).toHaveLength(2);
  });
});

describe("consent by mandate", () => {
  it("grants consent at once inside the limits and counts the order", async () => {
    const world = makeWorld();
    const { place, used, mandate } = await withMandate(world);
    const { order, approvalUrl } = await place(100_000);
    expect(order).toMatchObject({ state: "consent_granted", mandateId: mandate.id, mandatePeriod: "2027-01" });
    expect(order.consent).toMatchObject({ method: "mandate", mandateId: mandate.id });
    expect(approvalUrl).toBeUndefined();
    expect(verifyOrderConsent(order, world.consentKey.publicKey)).toBe(true);
    expect(await used("2027-01")).toBe(100_000);
    expect((await world.store.get<{ mandate: unknown }>("mandates", mandate.id))?.mandate).toEqual(mandate);
  });

  it("waits for a person outside the limits, and counts nothing", async () => {
    const world = makeWorld();
    const { place, used } = await withMandate(world);
    for (const [total, extra] of [
      [150_001, {}],
      [1_000, { offerId: "season_pass" }],
      [1_000, { domain: "other.example" }],
      [1_000, { currency: "USD" }],
    ] as const) {
      const { order, approvalUrl } = await place(total, extra);
      expect(order.state).toBe("consent_requested");
      expect(order.mandatePeriod).toBeUndefined();
      expect(order.events.at(-1)?.note).toMatch(/mandate/);
      const approved = await world.service.approve({
        orderId: order.id,
        approvalToken: tokenFrom(approvalUrl),
        decision: "approve",
        humanId: HUMAN,
      });
      expect(approved.consent?.method).toBe("human");
    }
    expect(await used("2027-01")).toBeUndefined();
  });

  it("never passes the monthly cap, even with simultaneous orders", async () => {
    const world = makeWorld();
    const { place, used } = await withMandate(world);
    const results = await Promise.all(Array.from({ length: 10 }, () => place(100_000)));
    expect(results.filter(({ order }) => order.state === "consent_granted")).toHaveLength(2);
    expect(await used("2027-01")).toBe(200_000);
  });

  it("starts from zero in a new month", async () => {
    const world = makeWorld();
    const { place, used } = await withMandate(world);
    world.clock.set("2027-01-31T23:50:00.000Z");
    await place(150_000);
    await place(100_000);
    expect((await place(1)).order.state).toBe("consent_requested");
    world.clock.set("2027-02-01T00:00:00.000Z");
    expect((await place(150_000)).order).toMatchObject({ state: "consent_granted", mandatePeriod: "2027-02" });
    expect([await used("2027-01"), await used("2027-02")]).toEqual([250_000, 150_000]);
  });

  it("returns usage to the month it came from when an order is canceled later", async () => {
    const world = makeWorld();
    const { place, used } = await withMandate(world);
    world.clock.set("2027-01-31T23:50:00.000Z");
    const january = await place(150_000);
    world.clock.set("2027-02-01T00:10:00.000Z");
    await place(100_000);
    await world.service.act({ orderId: january.order.id, actor: buyer, action: "cancel" });
    expect([await used("2027-01"), await used("2027-02")]).toEqual([0, 100_000]);
  });

  it("returns usage when the seller declines, a deadline passes, or a dispute ends in cancellation", async () => {
    const world = makeWorld();
    const { place, used } = await withMandate(world);
    const declined = await place(50_000);
    await world.service.act({ orderId: declined.order.id, actor: seller, action: "decline" });
    expect(await used("2027-01")).toBe(0);

    const disputed = await place(60_000);
    for (const [actor, action] of [
      [seller, "accept"],
      [seller, "fulfill"],
      [buyer, "dispute"],
    ] as const) {
      await world.service.act({ orderId: disputed.order.id, actor, action });
    }
    expect(await used("2027-01")).toBe(60_000);
    await world.service.act({ orderId: disputed.order.id, actor: seller, action: "cancel" });
    expect(await used("2027-01")).toBe(0);

    await place(70_000);
    world.clock.advance(DAY);
    await world.service.sweep();
    expect(await used("2027-01")).toBe(0);
  });

  it("keeps the usage of a completed order, and returns that of an expired one deleted by a late sweep", async () => {
    const world = makeWorld();
    const { place, used } = await withMandate(world);
    const done = await place(40_000);
    for (const [actor, action] of [
      [seller, "accept"],
      [seller, "fulfill"],
      [buyer, "complete"],
    ] as const) {
      await world.service.act({ orderId: done.order.id, actor, action });
    }
    await place(70_000);
    world.clock.advance(8 * DAY);
    expect((await world.service.sweep()).deleted).toBe(2);
    expect(await used("2027-01")).toBe(40_000);
  });

  it("stops using a mandate once it is revoked or expired", async () => {
    const world = makeWorld();
    const { place, mandates, mandate } = await withMandate(world, { expiresAt: "2027-01-02T00:00:00.000Z" });
    expect((await place(1_000)).order.state).toBe("consent_granted");
    world.clock.advance(DAY);
    expect((await place(1_000)).order.state).toBe("consent_requested");
    world.clock.set(START);
    await mandates.revoke({ mandateId: mandate.id, humanId: HUMAN });
    expect((await place(1_000)).order.state).toBe("consent_requested");
  });

  it("refuses a mandate that is unknown, belongs to another buyer, or was altered in storage", async () => {
    const world = makeWorld();
    const { mandate } = await withMandate(world);
    const quote = await world.quote();
    const place = (buyerId: string, mandateId: string, idempotencyKey: string) =>
      world.service.place({ buyerId, idempotencyKey, quote, mandateId });
    for (const mandateId of ["missing", "", "a/b", "..", "__x__"]) {
      await expect(place(BUYER, mandateId, "a")).rejects.toMatchObject({ code: "MANDATE_INVALID" });
    }
    await expect(place("buyer-2", mandate.id, "b")).rejects.toMatchObject({ code: "MANDATE_INVALID" });
    const raised = { ...mandate, maxPerOrder: { amount: 9_000_000, currency: "IDR" } };
    const record = await world.store.get("mandates", mandate.id);
    await world.store.transaction(async (tx) => tx.set("mandates", mandate.id, { ...record, mandate: raised }));
    await expect(place(BUYER, mandate.id, "c")).rejects.toMatchObject({ code: "MANDATE_INVALID" });
    expect(await world.store.list("orders")).toEqual([]);
  });
});
