import type { LiveConnectParameters, LiveServerMessage } from "@google/genai";
import { MemoryStore } from "@xvois/store";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LIVE_OVER_BUDGET, meteredLive } from "../../lib/server/live-spend";
import { createStoreLedger } from "../../lib/server/model-spend";

beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => undefined));
afterEach(() => vi.restoreAllMocks());

function setup(budgetUsd = 5) {
  const clock = { now: Date.parse("2026-12-28T23:59:00Z") };
  const store = new MemoryStore();
  const ledger = createStoreLedger({ store, budgetUsd, disabled: false, name: "live", period: "day", now: () => clock.now });
  const sessions: Array<{ parameters: LiveConnectParameters; close: ReturnType<typeof vi.fn> }> = [];
  const connect = meteredLive(async (parameters) => {
    const close = vi.fn();
    sessions.push({ parameters, close });
    return { sendRealtimeInput: vi.fn(), sendToolResponse: vi.fn(), close };
  }, ledger);
  const onclose = vi.fn();
  const open = () => connect({ model: "m", callbacks: { onmessage: vi.fn(), onclose } });
  const spent = async (day = "2026-12-28") =>
    (await store.get<{ spentUsd: number; reserved: object }>("model_spend", `live-${day}`)) ?? { spentUsd: 0, reserved: {} };
  const says = (index: number, usageMetadata: object) =>
    sessions[index]?.parameters.callbacks.onmessage({ usageMetadata } as LiveServerMessage);
  return { clock, open, spent, says, sessions, onclose };
}

const audioOut = (tokenCount: number) => ({ responseTokensDetails: [{ modality: "AUDIO", tokenCount }] });

it("records what a session cost, by kind of token", async () => {
  const { open, spent, says } = setup();
  const session = await open();
  says(0, {
    promptTokensDetails: [
      { modality: "TEXT", tokenCount: 1_000 },
      { modality: "AUDIO", tokenCount: 1_000 },
    ],
    ...audioOut(1_000),
    thoughtsTokenCount: 1_000,
  });
  session.close();
  await vi.waitFor(async () => expect((await spent()).spentUsd).toBeCloseTo(0.00075 + 0.003 + 0.012 + 0.0045));
  expect((await spent()).reserved).toEqual({});
});

it("opens no session whose highest cost no longer fits the day", async () => {
  const { clock, open, sessions } = setup(0.4);
  const opened = await Promise.allSettled([open(), open(), open()]);
  expect(opened.map(({ status }) => status).sort()).toEqual(["fulfilled", "fulfilled", "rejected"]);
  expect(sessions).toHaveLength(2);
  await expect(open()).rejects.toMatchObject({ code: "AI_BUDGET_EXCEEDED" });
  clock.now += 2 * 60_000;
  await open();
});

it("closes a session before it costs more than was held back, and pays it from the day it began", async () => {
  const { clock, open, spent, says, sessions, onclose } = setup();
  await open();
  clock.now += 2 * 60_000;
  says(0, audioOut(11_000));
  expect(sessions[0]?.close).toHaveBeenCalledOnce();
  expect(onclose).toHaveBeenCalledWith(expect.objectContaining({ reason: LIVE_OVER_BUDGET }));
  await vi.waitFor(async () => expect((await spent()).spentUsd).toBeCloseTo(0.132));
  expect((await spent("2026-12-29")).spentUsd).toBe(0);
});

it("counts a session in full when its server stopped before it could report", async () => {
  const { clock, open } = setup(0.2);
  clock.now = Date.parse("2026-12-28T08:00:00Z");
  await open();
  clock.now += 11 * 60_000;
  await expect(open()).rejects.toMatchObject({ code: "AI_BUDGET_EXCEEDED" });
});

it("gives the money back when Gemini cannot be reached", async () => {
  const ledger = {
    reserve: vi.fn(async () => ({ reservationId: "a", estimatedCostUsd: 1 })),
    settleReservation: vi.fn(),
    releaseReservation: vi.fn(),
  };
  const connect = meteredLive(async () => Promise.reject(new Error("down")), ledger);
  await expect(connect({ model: "m", callbacks: { onmessage: vi.fn() } })).rejects.toThrow("down");
  expect(ledger.releaseReservation).toHaveBeenCalledWith("a");
  expect(ledger.settleReservation).not.toHaveBeenCalled();
});
