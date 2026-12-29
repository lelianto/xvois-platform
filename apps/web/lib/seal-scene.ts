import type { Beat, Track } from "./scene-beats";

/** One signature that is checked again and again. Most of a round it is at rest, so it does not ask for attention. */
export const SEAL_BEATS: ReadonlyArray<Beat<"fade" | "read" | "fits">> = [
  { phase: "fade", ms: 800 },
  { phase: "read", ms: 2_200 },
  { phase: "fits", ms: 7_000 },
];
const START = 800;
const READ = START + 2_200;
const END = READ + 7_000;

export const SEAL = {
  /** The light goes over the pattern from left to right. */
  way: [
    [0, 1],
    [500, 1],
    [501, 0],
    [START, 0],
    [READ, 1],
    [END, 1],
  ],
  light: [
    [0, 0],
    [START - 200, 0],
    [START, 1],
    [READ, 1],
    [READ + 250, 0],
    [END, 0],
  ],
  checked: [
    [0, 1],
    [450, 0],
    [520, 0],
    [521, 1],
    [END, 1],
  ],
  mark: [
    [0, 1],
    [400, 0],
    [READ, 0],
    [READ + 300, 1],
    [END, 1],
  ],
} satisfies Record<string, Track>;
