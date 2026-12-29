/** One moment of a scene. It lasts `ms`, and then the next one starts. */
export interface Beat<Phase extends string = string> {
  phase: Phase;
  ms: number;
}

/** When a phase starts and ends. */
export function spanOf<Phase extends string>(beats: ReadonlyArray<Beat<Phase>>, phase: NoInfer<Phase>): { start: number; end: number } {
  let clock = 0;
  let start = 0;
  let end = 0;
  for (const beat of beats) {
    if (beat.phase === phase) {
      if (end === 0) start = clock;
      end = clock + beat.ms;
    }
    clock += beat.ms;
  }
  return { start, end };
}

/**
 * Where something is at which time: pairs of milliseconds and a value. It stays between two equal values. With "glide" it goes to
 * that value like a message that people have to read: off quickly, slowly through the middle, and quickly in.
 */
export type Track = ReadonlyArray<readonly [ms: number, value: number, way?: "glide"]>;

/** The middle half of the time is for the middle quarter of the way. */
const SLOW = { from: 0.25, way: 0.38 };
const SLOW_SPEED = (1 - 2 * SLOW.way) / (1 - 2 * SLOW.from);

/** How far a glide is, from 0 to 1. The speed never jumps. */
export function glide(share: number): number {
  if (share > 0.5) return 1 - glide(1 - share);
  if (share >= SLOW.from) return SLOW.way + (share - SLOW.from) * SLOW_SPEED;
  const at = share / SLOW.from;
  return SLOW.way * at * at * (3 - 2 * at) + SLOW.from * SLOW_SPEED * at * at * (at - 1);
}

/** The value of a track at one moment. It leaves a value slowly and arrives slowly. */
export function along(track: Track, now: number): number {
  const next = track.findIndex(([ms]) => now < ms);
  const [until, to, way] = track[next] ?? track.at(-1) ?? [0, 0];
  if (next <= 0) return to;
  const [from, value] = track[next - 1] ?? [0, to];
  const share = (now - from) / (until - from);
  return value + (to - value) * (way === "glide" ? glide(share) : share * share * (3 - 2 * share));
}
