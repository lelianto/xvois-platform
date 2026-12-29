import type { Beat, Track } from "./scene-beats";
import { spanOf } from "./scene-beats";

/** One price request: a buyer types it, the rules of the seller answer it one by one, and the total falls until both agree. */

export type DealPhase = "ask" | "rules" | "answer" | "sign" | "hold";

export const DEAL_BEATS: ReadonlyArray<Beat<DealPhase>> = [
  { phase: "ask", ms: 3_100 },
  { phase: "rules", ms: 3_000 },
  { phase: "answer", ms: 2_100 },
  { phase: "sign", ms: 1_900 },
  { phase: "hold", ms: 2_800 },
];
export const DEAL_ROUND_MS = DEAL_BEATS.reduce((sum, { ms }) => sum + ms, 0);

/** The numbers follow the real rules: 50 × $10 × 12, less 5%, then less 15%. */
export const DEAL = {
  request: "“We are 50 people. Can you do $8.50 for each user?”",
  answer: "“Yes, if you pay a year in advance.”",
  rules: [
    { term: "50 users or more", discount: "5% off" },
    { term: "A year paid in advance", discount: "10% off" },
    { term: "The most you allow", discount: "15% off" },
  ],
  totals: ["$6,000", "$5,700", "$5,100"],
} as const;

const at = (phase: DealPhase) => spanOf(DEAL_BEATS, phase);
const { start: ask, end: asked } = at("ask");
const { start: rules, end: ruled } = at("rules");
const { start: answer, end: answered } = at("answer");
const { start: sign, end: signed } = at("sign");
const END = DEAL_ROUND_MS;

/** What the last round left goes away in this time. */
export const GONE = 350;
export const TYPING = {
  request: { start: ask + 600, end: asked - 400 },
  answer: { start: answer + 200, end: answered - 500 },
};
/** When each rule gets its tick. */
const TICKS = [rules + 200, rules + 1_100, rules + 2_000] as const;

/** Something that comes at `start` and stays until the next round. */
const comes = (start: number, ms: number): Track => [
  [0, 1],
  [GONE, 0],
  [start, 0],
  [start + ms, 1],
  [END, 1],
];

/** Text that is typed fades out whole, and its place is empty when the typing starts. */
export const LEAVES: Track = [
  [0, 1],
  [GONE, 0],
  [GONE + 1, 1],
  [END, 1],
];
export const RULE_TICKS: readonly Track[] = TICKS.map((start) => comes(start, 300));

/** The card where something happens stands out. The last one always does. */
const active = (start: number, end: number): Track => [
  [0, 0],
  [start, 0],
  [start + 400, 1],
  [end, 1],
  [end + 400, 0],
  [END, 0],
];
export const ACTIVE = { request: active(ask + 100, asked), rules: active(rules, answered) };

/** Which of the three totals shows. It moves with the first two rules. */
export const TOTAL: Track = [
  [0, 2],
  [GONE + 250, 0],
  [TICKS[0] + 150, 0],
  [TICKS[0] + 650, 1],
  [TICKS[1] + 150, 1],
  [TICKS[1] + 650, 2],
  [END, 2],
];
export const SIGN = {
  note: comes(ruled - 500, 400),
  drawn: comes(sign + 100, 1_100),
  agreed: comes(signed - 600, 300),
} satisfies Record<string, Track>;
