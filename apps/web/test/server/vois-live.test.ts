import type { LiveConnectParameters, LiveServerMessage } from "@google/genai";
import { XvoisError } from "@xvois/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createVoisLive } from "../../lib/server/vois-live";
import type { VoisNeed, VoisOffer } from "../../lib/vois-shop";

const OFFER: VoisOffer = {
  kind: "catalog",
  id: "offer_start",
  seller: "AcmeMail",
  domain: "acmemail.example",
  title: "Start",
  quantity: 1,
  packGrams: null,
  currency: "IDR",
  period: "per_month",
  items: 99_000,
  shipping: 0,
  tax: null,
  total: 99_000,
  stock: "unknown",
  source: "https://acmemail.example/",
  checkedAt: "2026-12-28T00:00:00.000Z",
  sponsored: false,
  handoff: "https://acmemail.example/",
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function talk(options: { admit?: () => Promise<void>; refuse?: Error } = {}) {
  let parameters: LiveConnectParameters | undefined;
  const listeners: Record<string, (data: Buffer, binary: boolean) => void> = {};
  const sent: Array<Record<string, unknown> | "audio"> = [];
  const session = { sendRealtimeInput: vi.fn(), sendToolResponse: vi.fn(), close: vi.fn() };
  const connect = vi.fn(async (value: LiveConnectParameters) => {
    parameters = value;
    if (options.refuse) throw options.refuse;
    return session;
  });
  const find = vi.fn(async (need: VoisNeed) => ({ need, offers: [OFFER, { ...OFFER, title: "Growth" }], web: "ok" as const }));
  const socket = {
    send: (data: string | Uint8Array) => void sent.push(typeof data === "string" ? JSON.parse(data) : "audio"),
    close: vi.fn(),
    on: (event: string, listener: (data: Buffer, binary: boolean) => void) => {
      listeners[event] = listener;
    },
  };
  createVoisLive({ connect, model: "test-model", find, admit: options.admit ?? (async () => undefined) })(socket, "203.0.113.1");
  const browser = (data: object | Buffer) =>
    Buffer.isBuffer(data) ? listeners.message?.(data, true) : listeners.message?.(Buffer.from(JSON.stringify(data)), false);
  browser({ type: "start", language: "id", earlier: "" });
  await vi.advanceTimersByTimeAsync(0);
  const model = async (value: object) => {
    parameters?.callbacks.onmessage(value as LiveServerMessage);
    await vi.advanceTimersByTimeAsync(0);
  };
  const call = (name: string, args: object = {}) => model({ toolCall: { functionCalls: [{ id: name, name, args }] } });
  const answered = () => session.sendToolResponse.mock.lastCall?.[0].functionResponses[0].response;
  return {
    sent,
    session,
    connect,
    find,
    socket,
    browser,
    model,
    call,
    answered,
    closed: (reason: string) => parameters?.callbacks.onclose?.({ code: 1000, reason } as CloseEvent),
    leave: () => listeners.close?.(Buffer.alloc(0), false),
  };
}

it("greets first, then carries sound both ways", async () => {
  const { sent, session, browser, model } = await talk();
  expect(sent).toEqual([{ type: "ready" }]);
  expect(session.sendRealtimeInput.mock.calls[0]?.[0].text).toContain("Indonesian");
  browser(Buffer.from([1, 0]));
  expect(session.sendRealtimeInput).toHaveBeenLastCalledWith({ audio: { mimeType: "audio/pcm;rate=16000", data: "AQA=" } });
  await model({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: "AQI=" } }] } } });
  await model({ serverContent: { interrupted: true } });
  expect(sent.slice(1)).toEqual(["audio", { type: "interrupted" }]);
});

it("searches with what the buyer meant and gives the model prices it can only repeat", async () => {
  const { sent, find, call, answered } = await talk();
  await call("find_offers", {
    product: "arabica coffee",
    product_in_buyer_language: "kopi arabika",
    weight_grams: 2000,
    budget: 150_000,
    budget_currency: "IDR",
  });
  expect(find).toHaveBeenCalledWith(
    expect.objectContaining({
      product: "arabica coffee",
      alsoCalled: ["kopi arabika"],
      grams: 2000,
      budget: { amount: 150_000, currency: "IDR", billingUnit: "once" },
      anyPeriod: true,
    }),
    "203.0.113.1",
  );
  expect(sent).toContainEqual(expect.objectContaining({ type: "offers" }));
  expect(answered().offers[0]).toMatchObject({ number: 1, say_price: "99000 rupiah per month", stock: "not confirmed" });
});

it("chooses and opens checkout only for offers on the screen", async () => {
  const { sent, call, answered } = await talk();
  await call("open_checkout");
  expect(answered().status).toBe("no_offer");
  await call("find_offers", { product: "email" });
  await call("choose_offer", { number: 3 });
  expect(answered().status).toBe("invalid");
  await call("choose_offer", { number: 2 });
  await call("open_checkout");
  expect(sent.slice(-2)).toEqual([{ type: "choose", number: 2 }, { type: "checkout" }]);
});

it("asks for the currency instead of guessing it, and stops searching at the limit", async () => {
  const { find, call, answered } = await talk();
  await call("find_offers", { product: "email", budget: 20 });
  expect(answered().status).toBe("invalid");
  for (let count = 0; count < 13; count += 1) await call("find_offers", { product: "email" });
  expect(answered().status).toBe("limit_reached");
  expect(find).toHaveBeenCalledTimes(12);
});

it("ends after silence, but not while the buyer still hears an answer", async () => {
  const { sent, session, model } = await talk();
  // Thirty seconds of speech that arrive at once.
  await model({
    serverContent: {
      modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm", data: Buffer.alloc(48_000 * 30).toString("base64") } }] },
    },
  });
  await vi.advanceTimersByTimeAsync(45_000);
  expect(session.close).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(7_000);
  expect(sent.at(-1)).toEqual({ type: "end", reason: "idle" });
  expect(session.close).toHaveBeenCalledOnce();
});

it("ends after three minutes even if somebody keeps talking", async () => {
  const { sent, model } = await talk();
  for (let second = 0; second < 185; second += 5) {
    await model({ serverContent: { inputTranscription: { text: "hm" } } });
    await vi.advanceTimersByTimeAsync(5_000);
  }
  expect(sent.at(-1)).toEqual({ type: "end", reason: "time" });
});

it("does not reach the model when the daily limit is used up", async () => {
  const { sent, connect } = await talk({
    admit: async () => {
      throw new XvoisError("RATE_LIMITED", "Enough for today.");
    },
  });
  expect(sent).toEqual([{ type: "end", reason: "busy" }]);
  expect(connect).not.toHaveBeenCalled();
});

it("cuts off sound that comes faster than speech, and closes the model when the page goes", async () => {
  const flood = await talk();
  for (let count = 0; count < 10; count += 1) flood.browser(Buffer.alloc(60_000));
  expect(flood.sent.at(-1)).toEqual({ type: "end", reason: "error" });
  const page = await talk();
  page.leave();
  expect(page.session.close).toHaveBeenCalledOnce();
});

it("says that it is busy when the budget of the day is used up, and rests when one conversation used its share", async () => {
  const refused = await talk({ refuse: new XvoisError("AI_BUDGET_EXCEEDED", "Used up.") });
  expect(refused.sent).toEqual([{ type: "end", reason: "busy" }]);
  const long = await talk();
  long.closed("budget");
  expect(long.sent.at(-1)).toEqual({ type: "end", reason: "time" });
});
