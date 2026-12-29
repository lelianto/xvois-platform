import type { LiveServerMessage, ModalityTokenCount } from "@google/genai";
import { type LiveConnect, type SpendLedger, vertexLive } from "@xvois/ai";
import type { Store } from "@xvois/store";
import type { voiceConfig } from "../voice";
import { logError } from "./log";
import { createStoreLedger } from "./model-spend";

/** USD per million tokens of Gemini 3.8 Live, read on 2026-12-28. The older Live model costs the same or less. */
const PRICE = { audioIn: 3, textIn: 0.75, audioOut: 12, textOut: 4.5 };
/** Google also names these prices per minute of sound. */
const HEARD_USD_PER_MS = 0.005 / 60_000;
const SPOKEN_USD_PER_MS = 0.018 / 60_000;
const HEARD_BYTES_PER_MS = 32;
const SPOKEN_BYTES_PER_MS = 48;

/** More than the longest conversation should cost. This much is held back when one starts. */
export const LIVE_SESSION_USD = 0.15;
export const LIVE_OVER_BUDGET = "budget";

const bytesOf = (base64: string) => Buffer.byteLength(base64, "base64");

function priceOf(details: ModalityTokenCount[] | undefined, total: number | undefined, audio: number, text: number) {
  // Without details everything counts as sound, which is the higher price.
  if (!details?.length) return (total ?? 0) * audio;
  return details.reduce((sum, { modality, tokenCount }) => sum + (tokenCount ?? 0) * (modality === "TEXT" ? text : audio), 0);
}

function usageUsd(usage: NonNullable<LiveServerMessage["usageMetadata"]>) {
  const input = priceOf(usage.promptTokensDetails, usage.promptTokenCount, PRICE.audioIn, PRICE.textIn);
  const output = priceOf(usage.responseTokensDetails, usage.responseTokenCount, PRICE.audioOut, PRICE.textOut);
  return (
    (input + output + (usage.thoughtsTokenCount ?? 0) * PRICE.textOut + (usage.toolUsePromptTokenCount ?? 0) * PRICE.audioIn) / 1_000_000
  );
}

/**
 * Pays every Gemini Live session from `ledger`. A session only opens when its highest cost still fits, and it is closed
 * when it nears that cost, so the budget cannot be passed. It rather counts too much than too little.
 */
export function meteredLive(connect: LiveConnect, ledger: SpendLedger): LiveConnect {
  return async (parameters) => {
    const { reservationId } = await ledger.reserve(LIVE_SESSION_USD);
    let usd = 0;
    /** Sound that no usage report has covered yet. */
    let spokenMs = 0;
    let settled = false;

    async function settle() {
      if (settled) return;
      settled = true;
      try {
        const costUsd = usd + spokenMs * SPOKEN_USD_PER_MS;
        await ledger.settleReservation(reservationId, { model: parameters.model, inputTokens: 0, outputTokens: 0, costUsd });
      } catch (error) {
        // The reservation runs out later and then counts in full.
        logError("gemini live spend was not recorded", error);
      }
    }

    try {
      const { callbacks } = parameters;
      const session = await connect({
        ...parameters,
        callbacks: {
          ...callbacks,
          onmessage: (message) => {
            for (const part of message.serverContent?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) spokenMs += bytesOf(part.inlineData.data) / SPOKEN_BYTES_PER_MS;
            }
            if (message.usageMetadata) {
              usd += usageUsd(message.usageMetadata);
              spokenMs = 0;
            }
            callbacks.onmessage(message);
            if (!settled && usd + spokenMs * SPOKEN_USD_PER_MS > LIVE_SESSION_USD * 0.8) {
              session.close();
              void settle();
              callbacks.onclose?.({ code: 1000, reason: LIVE_OVER_BUDGET } as CloseEvent);
            }
          },
          onclose: (event) => {
            void settle();
            callbacks.onclose?.(event);
          },
          onerror: (event) => {
            void settle();
            callbacks.onerror?.(event);
          },
        },
      });
      return {
        sendRealtimeInput: (input) => {
          if (input.audio?.data) usd += (bytesOf(input.audio.data) / HEARD_BYTES_PER_MS) * HEARD_USD_PER_MS;
          session.sendRealtimeInput(input);
        },
        sendToolResponse: (input) => session.sendToolResponse(input),
        close: () => {
          session.close();
          void settle();
        },
      };
    } catch (error) {
      if (!settled) await ledger.releaseReservation(reservationId);
      throw error;
    }
  };
}

/** Gemini Live for the whole site. Vois and the pages of sellers share one budget per day, counted for all servers. */
export function siteLive(env: NodeJS.ProcessEnv, store: Store, config: NonNullable<ReturnType<typeof voiceConfig>>): LiveConnect {
  const wanted = Number(env.XVOIS_LIVE_BUDGET_USD || "5");
  const budgetUsd = Number.isFinite(wanted) && wanted >= 0 ? wanted : 5;
  return meteredLive(vertexLive(config), createStoreLedger({ store, budgetUsd, disabled: false, name: "live", period: "day" }));
}
