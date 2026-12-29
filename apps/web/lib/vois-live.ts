import type { VoisLanguage, VoisResult } from "./vois-shop";

/** What the server sends as text. Binary messages are 16-bit PCM of `VOICE_OUTPUT_RATE`. */
export type VoisLiveEvent =
  | { type: "ready" }
  /** Words as they are recognised or spoken. They come in pieces, spaces included. */
  | { type: "heard" | "said"; text: string }
  /** The buyer spoke over Vois, so what is still to be played is void. */
  | { type: "interrupted" }
  | { type: "turn" }
  | { type: "searching" }
  | { type: "offers"; result: VoisResult }
  /** Makes this offer the shown one. Counts from 1, in the order of the last `offers`. */
  | { type: "choose"; number: number }
  | { type: "checkout" }
  | { type: "end"; reason: VoisLiveEnd };

export type VoisLiveEnd = "idle" | "time" | "busy" | "error";

/** What the browser sends as text. Binary messages are 16-bit PCM of `VOICE_INPUT_RATE`. */
export type VoisLiveInput = { type: "start"; language: VoisLanguage; earlier: string } | { type: "text"; text: string };

export const VOIS_LIVE_PATH = "/api/vois/live";
