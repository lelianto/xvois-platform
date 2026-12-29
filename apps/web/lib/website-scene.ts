import type { Beat, Track } from "./scene-beats";
import { spanOf } from "./scene-beats";

/** From a web page to an agent: one thing that changes its shape. Sizes are pixels in a box that is 416 high. */

export type WebsitePhase = "address" | "read" | "find" | "approve" | "live" | "ask" | "answer";

export const WEBSITE_BEATS: ReadonlyArray<Beat<WebsitePhase>> = [
  { phase: "address", ms: 2_100 },
  { phase: "read", ms: 2_200 },
  { phase: "find", ms: 1_400 },
  { phase: "approve", ms: 1_800 },
  { phase: "live", ms: 1_200 },
  { phase: "ask", ms: 1_100 },
  { phase: "answer", ms: 2_900 },
];
export const WEBSITE_ROUND_MS = WEBSITE_BEATS.reduce((sum, { ms }) => sum + ms, 0);

/** The step of the list next to the picture that each phase belongs to. */
export const WEBSITE_STEP_OF: Record<WebsitePhase, number> = { address: 1, read: 2, find: 3, approve: 4, live: 5, ask: 5, answer: 5 };

export const WEBSITE = {
  address: "software.example",
  prices: [
    { name: "Starter plan", price: "$5" },
    { name: "Team plan", price: "$10" },
    { name: "Business plan", price: "$18" },
  ],
  question: "What does the Team plan cost?",
  answer: "$10 per user a month",
} as const;

const at = (phase: WebsitePhase) => spanOf(WEBSITE_BEATS, phase);
const { end: opened } = at("address");
const { start: read, end: readEnd } = at("read");
const { start: find, end: found } = at("find");
const { start: approve } = at("approve");
const { start: live } = at("live");
const { start: ask, end: asked } = at("ask");
const { start: answer } = at("answer");
const END = WEBSITE_ROUND_MS;

/** The pointer presses here. */
export const PRESS = approve + 800;
/** Typing takes this part of the first phase. Before it, the agent of the last round widens to an empty bar. */
export const TYPING = { start: 500, end: 1_500 };
const OPEN = { start: 1_600, end: opened };

/** One shape, given by how far each edge is from the box. `x` is a share of the width, `inset` adds pixels to it. */
interface Shape {
  top: number;
  bottom: number;
  x: number;
  inset: number;
  round: number;
}
const BAR: Shape = { top: 176, bottom: 192, x: 6, inset: 0, round: 24 };
const PAGE: Shape = { top: 0, bottom: 0, x: 0, inset: 0, round: 24 };
const DATA: Shape = { top: 60, bottom: 60, x: 7, inset: 0, round: 24 };
const AGENT: Shape = { top: 32, bottom: 272, x: 50, inset: -56, round: 56 };

const STAYS: ReadonlyArray<readonly [ms: number, Shape]> = [
  [0, AGENT],
  [500, BAR],
  [OPEN.start, BAR],
  [OPEN.end, PAGE],
  [find, PAGE],
  [found - 500, DATA],
  [live, DATA],
  [live + 700, AGENT],
  [END, AGENT],
];
const edge = (name: keyof Shape): Track => STAYS.map(([ms, shape]) => [ms, shape[name]] as const);
export const SHAPE: Record<keyof Shape, Track> = {
  top: edge("top"),
  bottom: edge("bottom"),
  x: edge("x"),
  inset: edge("inset"),
  round: edge("round"),
};

const during = (from: number, until: number, fade = 250): Track => [
  [0, 0],
  [from, 0],
  [from + fade, 1],
  [until, 1],
  [until + fade, 0],
  [END, 0],
];

export const TRACKS = {
  addressY: [
    [0, 176],
    [OPEN.start, 176],
    [OPEN.end, 0],
    [find + 400, 0],
    [find + 401, 176],
    [END, 176],
  ],
  address: during(400, find, 300),
  page: during(OPEN.start + 150, find, 350),
  scanY: [
    [0, 0],
    [read, 0],
    [readEnd - 150, 416],
    [readEnd, 416],
    [END, 416],
    [END + 1, 0],
  ],
  scan: during(read, readEnd - 300, 150),
  data: during(found - 400, live, 200),
  button: during(found - 250, live, 200),
  press: [
    [0, 1],
    [PRESS - 100, 1],
    [PRESS, 0.94],
    [PRESS + 150, 1],
    [END, 1],
  ],
  pointer: during(approve, PRESS + 600, 200),
  pointerX: [
    [0, 140],
    [approve, 140],
    [PRESS - 150, 24],
    [END - 1, 24],
    [END, 140],
  ],
  pointerY: [
    [0, 90],
    [approve, 90],
    [PRESS - 150, 0],
    [END - 1, 0],
    [END, 90],
  ],
  face: [
    [0, 1],
    [250, 0],
    [live + 450, 0],
    [live + 750, 1],
    [END, 1],
  ],
  label: [
    [0, 1],
    [250, 0],
    [live + 700, 0],
    [live + 1_000, 1],
    [END, 1],
  ],
  questionX: [
    [0, 0],
    [300, 0],
    [301, -60],
    [ask, -60],
    [ask + 500, 0],
    [END, 0],
  ],
  question: [
    [0, 1],
    [250, 0],
    [ask, 0],
    [ask + 300, 1],
    [END, 1],
  ],
  answer: [
    [0, 1],
    [250, 0],
    [answer, 0],
    [answer + 200, 1],
    [END, 1],
  ],
  /** How far the price has come from the agent to its place. */
  answerWay: [
    [0, 1],
    [300, 1],
    [301, 0],
    [answer, 0],
    [answer + 500, 1],
    [END, 1],
  ],
} satisfies Record<string, Track>;

/** When the reading line has passed a price. The page shows the prices from 176 to 304. */
export const readAt = (index: number) => read + 950 + index * 220;
/** A price leaves the page, becomes data, and then goes into the agent. One after another, so the eye can follow each. */
export function priceTracks(index: number): { y: Track; scale: Track; shown: Track; marked: Track; checked: Track } {
  const page = 176 + index * 44;
  const data = 84 + index * 52;
  const leave = find + 150 + index * 120;
  const enter = live + 50 + index * 100;
  const mark = readAt(index);
  const check = PRESS + 150 + index * 180;
  return {
    y: [
      [0, page],
      [leave, page],
      [leave + 600, data],
      [enter, data],
      [enter + 450, 66],
      [END - 1, 66],
      [END, page],
    ],
    scale: [
      [0, 0.92],
      [leave, 0.92],
      [leave + 300, 1.06],
      [leave + 600, 1],
      [enter, 1],
      [enter + 450, 0.1],
      [END - 1, 0.1],
      [END, 0.92],
    ],
    shown: during(OPEN.start + 150, enter + 200),
    marked: during(mark, live),
    checked: during(check, enter + 300, 200),
  };
}

/** A ring leaves the agent when it goes live, when a question arrives and when the price goes out. From 0 to 1 each time. */
export function ringAt(now: number): number {
  const last = [live + 600, asked - 500, answer].filter((ms) => ms <= now).at(-1);
  return last === undefined ? 0 : Math.min((now - last) / 900, 1);
}
