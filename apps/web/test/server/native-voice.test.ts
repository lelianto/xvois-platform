import type { LiveConnectParameters, LiveServerMessage } from "@google/genai";
import { createNativeVoiceTurn } from "@xvois/ai";
import { describe, expect, it, vi } from "vitest";

const approved = { text: "Agency costs USD 49 per month.", answered: true, sources: [], buyUrl: "https://example.com/buy" };
const audio = { serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: "AQI=" } }] } } };
const tool = { toolCall: { functionCalls: [{ id: "call", name: "ask_seller", args: { question: "How much is Agency?" } }] } };

function fixture() {
  let params: LiveConnectParameters;
  const sendRealtimeInput = vi.fn();
  const sendToolResponse = vi.fn();
  const close = vi.fn();
  const connect = vi.fn(async (config: LiveConnectParameters) => {
    params = config;
    return { sendRealtimeInput, sendToolResponse, close };
  });
  const run = createNativeVoiceTurn(connect, "test-model");
  return {
    run,
    connect,
    close,
    sendRealtimeInput,
    sendToolResponse,
    message: (value: object) => params.callbacks.onmessage(value as LiveServerMessage),
  };
}

describe("native buyer voice", () => {
  it("sends PCM and only plays model audio after reading the approved seller answer", async () => {
    const voice = fixture();
    const ask = vi.fn(async () => approved);
    const done = voice.run({ audio: "AAA=", ask, signal: new AbortController().signal });
    voice.message({ setupComplete: {} });
    await vi.waitFor(() =>
      expect(voice.sendRealtimeInput).toHaveBeenCalledWith({ audio: { mimeType: "audio/pcm;rate=16000", data: "AAA=" } }),
    );
    voice.message(audio);
    voice.message(tool);
    await vi.waitFor(() => expect(voice.sendToolResponse).toHaveBeenCalledOnce());
    expect(ask).toHaveBeenCalledWith("How much is Agency?");
    expect(voice.sendToolResponse).toHaveBeenCalledWith({
      functionResponses: [{ id: "call", name: "ask_seller", response: { answer: approved.text } }],
    });
    voice.message(audio);
    voice.message({ serverContent: { turnComplete: true } });
    expect(await done).toEqual({ question: "How much is Agency?", answer: approved, audio: "AQI=" });
    expect(voice.close).toHaveBeenCalledOnce();
  });

  it("fails closed if the model answers without the seller tool", async () => {
    const voice = fixture();
    const ask = vi.fn(async () => approved);
    const done = voice.run({ audio: "AAA=", ask, signal: new AbortController().signal });
    voice.message({ setupComplete: {} });
    voice.message({ serverContent: { turnComplete: true } });
    await expect(done).rejects.toThrow();
    expect(ask).not.toHaveBeenCalled();
    expect(voice.close).toHaveBeenCalledOnce();
  });

  it("waits for the seller when Vertex emits turn completion during the tool call", async () => {
    const voice = fixture();
    const seller = Promise.withResolvers<typeof approved>();
    const ask = vi.fn(() => seller.promise);
    const done = voice.run({ audio: "AAA=", ask, signal: new AbortController().signal });
    const outcome = done.catch((error: unknown) => error);
    voice.message({ setupComplete: {} });
    await vi.waitFor(() => expect(voice.sendRealtimeInput).toHaveBeenCalled());
    voice.message(tool);
    expect(ask).toHaveBeenCalledOnce();
    voice.message(audio);
    voice.message({ serverContent: { turnComplete: true } });
    seller.resolve(approved);
    await Promise.resolve();
    voice.message(audio);
    voice.message({ serverContent: { turnComplete: true } });
    expect(await outcome).toEqual({ question: "How much is Agency?", answer: approved, audio: "AQI=" });
    expect(voice.sendToolResponse).toHaveBeenCalledOnce();
  });

  it("answers a Vertex tool call that arrives without an ID", async () => {
    const voice = fixture();
    const ask = vi.fn(async () => approved);
    const done = voice.run({ audio: "AAA=", ask, signal: new AbortController().signal });
    const outcome = done.catch((error: unknown) => error);
    voice.message({ setupComplete: {} });
    await vi.waitFor(() => expect(voice.sendRealtimeInput).toHaveBeenCalled());
    voice.message({
      toolCall: { functionCalls: [{ name: "ask_seller", args: { question: "How much is Agency?" } }] },
    });
    await Promise.resolve();
    voice.message(audio);
    voice.message({ serverContent: { turnComplete: true } });
    expect(await outcome).toEqual({ question: "How much is Agency?", answer: approved, audio: "AQI=" });
    expect(voice.sendToolResponse).toHaveBeenCalledWith({
      functionResponses: [{ name: "ask_seller", response: { answer: approved.text } }],
    });
  });

  it("closes the native session when the buyer cancels", async () => {
    const voice = fixture();
    const controller = new AbortController();
    const done = voice.run({ audio: "AAA=", ask: async () => approved, signal: controller.signal });
    voice.message({ setupComplete: {} });
    controller.abort();
    await expect(done).rejects.toThrow();
    expect(voice.close).toHaveBeenCalledOnce();
  });
});
