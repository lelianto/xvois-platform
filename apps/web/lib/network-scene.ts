import type { Beat } from "./scene-beats";

/** The agents that go around XVOIS: where they are, and who asks what. */

export interface Exchange {
  question: string;
  /** The whole price in dollars. */
  price: number;
}

/** Two questions in each round. They are short, because on a phone the bubble has to fit between two agents. */
export const EXCHANGES: ReadonlyArray<readonly [Exchange, Exchange]> = [
  [
    { question: "3 nights for two?", price: 360 },
    { question: "50 users, a month?", price: 500 },
  ],
  [
    { question: "50,000 emails?", price: 24 },
    { question: "2 seats, Saturday?", price: 90 },
  ],
  [
    { question: "A logo, 2 drafts?", price: 240 },
    { question: "10 kg of coffee?", price: 180 },
  ],
];

export type NetworkPhase = "ask" | "in" | "work" | "out" | "hold";
export interface NetworkBeat extends Beat<NetworkPhase> {
  /** Which of the two questions. */
  exchange: 0 | 1;
}

const ONE: ReadonlyArray<Beat<NetworkPhase>> = [
  { phase: "ask", ms: 1_300 },
  { phase: "in", ms: 900 },
  { phase: "work", ms: 500 },
  { phase: "out", ms: 900 },
  { phase: "hold", ms: 2_400 },
];
export const EXCHANGE_MS = ONE.reduce((sum, { ms }) => sum + ms, 0);
export const NETWORK_ROUND_MS = EXCHANGE_MS * 2;
export const NETWORK_BEATS: readonly NetworkBeat[] = ([0, 1] as const).flatMap((exchange) => ONE.map((beat) => ({ ...beat, exchange })));

/** How long one turn takes. Both rings turn together, so an inner agent never crosses the line of the one that asks. */
export const TURN_MS = 96_000;

const part = (value: number) => ((value % 1) + 1) % 1;
/** Browsers and the server round differently, so the page keeps four digits. */
const round = (value: number) => Math.round(value * 10_000) / 10_000;

/** A place on a round ring, as shares of its radius. 0 is on the right, 0.25 at the bottom and 0.75 at the top. */
export function onRing(share: number): { x: number; y: number } {
  const angle = part(share) * 2 * Math.PI;
  return { x: round(Math.cos(angle)), y: round(Math.sin(angle)) };
}

/** How far agent `index` of `count` has gone around at a moment since the page started to move. */
export const shareAt = (index: number, count: number, now: number, turn: number) => index / count + now / turn;

/** The outer agent that asks: the one nearest to the top for the first question, and to the bottom for the second. */
export function askerAt(count: number, start: number, exchange: 0 | 1): number {
  const goal = exchange === 0 ? 0.75 : 0.25;
  const away = (index: number) => {
    const gap = part(shareAt(index, count, start + EXCHANGE_MS / 2, TURN_MS) - goal);
    return Math.min(gap, 1 - gap);
  };
  return Array.from({ length: count }, (_, index) => index).reduce((best, index) => (away(index) < away(best) ? index : best), 0);
}

/** Milliseconds that the inner ring takes to open for the next line. The line appears after that. */
export const OPENS_MS = 600;
/** How far the inner agents stay from the line, as a share of their ring. */
const CLEAR = 0.125;
/** The first picture of the inner ring, so that no inner agent stands right on a line. */
const INNER_START = 0.12;

/** How far a place on the inner ring moves to stay away from a line. The others come closer together, so no place is lost. */
function besides(share: number, line: number): number {
  const away = part(share - line + 0.5) - 0.5;
  return Math.sign(away) * (CLEAR + Math.abs(away) * (1 - 2 * CLEAR)) - away;
}

/**
 * Where inner agent `index` of `count` is. The ring opens where the line between XVOIS and the asking agent goes through it,
 * so nothing ever covers that line.
 */
export function innerShareAt(index: number, count: number, now: number, outer: number): number {
  const share = INNER_START + shareAt(index, count, now, TURN_MS);
  const order = Math.floor(now / EXCHANGE_MS + 1e-6);
  const lineOf = (which: number) => shareAt(askerAt(outer, which * EXCHANGE_MS, part(which / 2) < 0.25 ? 0 : 1), outer, now, TURN_MS);
  const opened = Math.min(Math.max((now - order * EXCHANGE_MS) / OPENS_MS, 0), 1);
  const eased = opened * opened * (3 - 2 * opened);
  return share + besides(share, lineOf(order - 1)) * (1 - eased) + besides(share, lineOf(order)) * eased;
}

/** The inner ring, as a share of the outer one. */
export const INNER_RADIUS = 0.5;
/** Where the bubble is: a little nearer to the middle than its agent, and this many pixels towards the middle. */
export const BUBBLE = { x: 0.8, towards: 44, phone: 38 };

/** The dots of the line, from XVOIS to the edge of the bubble. A phone has room for the first ones only. */
export const LINE_DOTS: readonly number[] = [0.27, 0.32, 0.37, 0.42, 0.47, 0.52, 0.57, 0.62];
export const PHONE_DOTS = 5;
