import type { Beat, Track } from "./scene-beats";
import { spanOf } from "./scene-beats";

/** Two agents that find, ask, work out, sign and check. Then one number is changed, and the check fails. */

export type AgentsPhase = "find" | "ask" | "work" | "sign" | "send" | "check" | "change" | "fail" | "hold";

/** Longer than the other scenes, so there is time to read each message on its way. */
export const AGENTS_BEATS: ReadonlyArray<Beat<AgentsPhase>> = [
  { phase: "find", ms: 3_100 },
  { phase: "ask", ms: 2_500 },
  { phase: "work", ms: 1_200 },
  { phase: "sign", ms: 900 },
  { phase: "send", ms: 2_000 },
  { phase: "check", ms: 1_300 },
  { phase: "change", ms: 1_700 },
  { phase: "fail", ms: 1_200 },
  { phase: "hold", ms: 2_100 },
];
export const AGENTS_ROUND_MS = AGENTS_BEATS.reduce((sum, { ms }) => sum + ms, 0);

/** The step in words that each phase belongs to. */
export const AGENTS_STEP_OF: Record<AgentsPhase, number> = {
  find: 1,
  ask: 2,
  work: 3,
  sign: 4,
  send: 4,
  check: 5,
  change: 5,
  fail: 5,
  hold: 5,
};

const at = (phase: AgentsPhase) => spanOf(AGENTS_BEATS, phase);
const find = at("find").start;
const ask = at("ask").start;
const work = at("work").start;
const sign = at("sign").start;
const send = at("send").start;
const check = at("check").start;
const change = at("change").start;
const fail = at("fail").start;
const END = AGENTS_ROUND_MS;

/** Places from the left, as shares of the width. */
const BUYER = 14;
const SELLER = 86;
const LEFT = 26;
const RIGHT = 74;

/** Fades out at the start of a round what stayed at the end of the last one, then comes back at `from`. */
const from = (ms: number, fade = 250): Track => [
  [0, 1],
  [300, 0],
  [ms, 0],
  [ms + fade, 1],
  [END, 1],
];
/** 0 until `start`, 1 after `end`. It goes back while nothing can be seen. */
const step = (start: number, end: number): Track => [
  [0, 1],
  [300, 1],
  [301, 0],
  [start, 0],
  [end, 1],
  [END, 1],
];
const message = (start: number, end: number, a: number, b: number): { x: Track; shown: Track } => ({
  x: [
    [0, a],
    [start, a],
    [end, b, "glide"],
    [END - 1, b],
    [END, a],
  ],
  shown: [
    [0, 0],
    [start, 0],
    [start + 200, 1],
    [end - 300, 1],
    [end, 0],
    [END, 0],
  ],
});

/** When the buyer sends out its call, and when the seller answers with its card. */
export const CALL = { start: find + 200, end: find + 800 };
export const CARD = message(find + 600, find + 3_050, SELLER, BUYER);
export const QUESTION = message(ask, ask + 2_450, BUYER, SELLER);

export const QUOTE = {
  shown: from(work),
  x: [
    [0, LEFT],
    [300, LEFT],
    [301, RIGHT],
    [send, RIGHT],
    [send + 1_900, LEFT, "glide"],
    [END, LEFT],
  ],
  /** The two numbers move together and become the total. */
  worked: step(work + 450, work + 950),
  signed: step(sign, sign + 750),
  /** The pattern of the seller's key comes down on the pattern of the quote. */
  key: [
    [0, 0],
    [check, 0],
    [check + 700, 1],
    [END, 1],
    [END + 1, 0],
  ],
  keyShown: [
    [0, 0],
    [check, 0],
    [check + 250, 1],
    [check + 800, 1],
    [check + 1_000, 0],
    [END, 0],
  ],
  checked: step(check + 750, check + 950),
} satisfies Record<string, Track>;

export const COPY = {
  shown: from(change),
  x: [
    [0, RIGHT],
    [300, RIGHT],
    [301, LEFT],
    [change + 100, LEFT],
    [change + 1_000, RIGHT],
    [END, RIGHT],
  ],
  changed: step(change + 1_200, change + 1_500),
  key: [
    [0, 0],
    [fail, 0],
    [fail + 600, 1],
    [END, 1],
    [END + 1, 0],
  ],
  keyShown: [
    [0, 0],
    [fail, 0],
    [fail + 250, 1],
    [fail + 700, 1],
    [fail + 900, 0],
    [END, 0],
  ],
  /** The pattern falls apart, because it belongs to another number. */
  broken: step(fail + 600, fail + 1_000),
} satisfies Record<string, Track>;
