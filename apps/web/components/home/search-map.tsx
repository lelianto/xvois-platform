"use client";

import { BedDouble, Check, Footprints, type LucideIcon, Mail } from "lucide-react";
import { type MotionValue, useTransform } from "motion/react";
import * as m from "motion/react-m";
import { useShare } from "@/components/home/scene";
import { ExampleText } from "@/components/home/section";
import { XvoisMark } from "@/components/xvois-mark";
import { spanOf } from "@/lib/scene-beats";
import { overBudget, type SearchBeat, type SearchExample, type SearchPhase, shopAt, winnerOf } from "@/lib/search-scene";
import { cn } from "@/lib/utils";

const ICONS: Record<SearchExample["id"], LucideIcon> = { shoes: Footprints, hotel: BedDouble, email: Mail };
const WIDTH = 400;
const HEIGHT = 480;
const HUB = { x: 200, y: 216 };
/** Where the three shops turn up. Each search starts at another place, so the picture is not the same twice. */
const SPOTS = [
  { x: 78, y: 82 },
  { x: 322, y: 124 },
  { x: 196, y: 386 },
] as const;
/** Websites without an agent. They are seen and passed by. */
const SITES = [
  [186, 50],
  [244, 24],
  [376, 24],
  [20, 128],
  [22, 190],
  [120, 210],
  [54, 268],
  [106, 332],
  [24, 372],
  [66, 440],
  [290, 236],
  [374, 236],
  [302, 320],
  [368, 356],
  [312, 430],
] as const;
/** The wave reaches this far, past the last website. */
const REACH = 280;
const WAVE_MS = 1_000;
const HALO_MS = 1_500;

type Point = { x: number; y: number };
const spotOf = (run: number, shop: number): Point => SPOTS[(shop + run) % SPOTS.length] ?? SPOTS[0];
const place = ({ x, y }: Point) => ({ left: `${(x / WIDTH) * 100}%`, top: `${(y / HEIGHT) * 100}%` });

export interface SearchView {
  example: SearchExample;
  beats: readonly SearchBeat[];
  beat: SearchBeat;
  run: number;
  time: MotionValue<number>;
  /** Whether the search has reached a phase. */
  reached: (phase: SearchPhase) => boolean;
}

export type ShopState = "idle" | "asked" | "fits" | "over" | "full" | "won";

export function shopState({ example, beat, reached }: SearchView, index: number): ShopState {
  if (!reached("ask")) return "idle";
  if (!beat.answered.includes(index)) return "asked";
  const shop = shopAt(example, index);
  if (overBudget(example, shop)) return "over";
  if (!reached("compare")) return "fits";
  if (shop.full) return "full";
  return index === winnerOf(example) ? "won" : "fits";
}

/** A dot on its way between two points. With `every` it starts again until the time is up. */
function Pulse(props: {
  time: MotionValue<number>;
  from: Point;
  to: Point;
  start: number;
  end: number;
  every?: number;
  className: string;
}) {
  const { time, from, to, start, end, every = end - start } = props;
  const share = useTransform(time, (now) => (now < start || now >= end ? -1 : ((now - start) % every) / every));
  const eased = (value: number) => value * value * (3 - 2 * value);
  const x = useTransform(share, (value) => from.x + (to.x - from.x) * eased(Math.max(value, 0)));
  const y = useTransform(share, (value) => from.y + (to.y - from.y) * eased(Math.max(value, 0)));
  const opacity = useTransform(share, (value) => (value < 0 ? 0 : Math.min(1, value * 8, (1 - value) * 8)));
  return <m.circle r={6} style={{ x, y, opacity }} className={props.className} />;
}

function Wave({ time, start }: { time: MotionValue<number>; start: number }) {
  const share = useShare(time, start, start + WAVE_MS);
  const scale = useTransform(share, (value) => Math.max(value, 0.01));
  const opacity = useTransform(share, (value) => (value === 0 || value === 1 ? 0 : 1 - value * 0.8));
  return (
    <m.circle
      cx={HUB.x}
      cy={HUB.y}
      r={REACH}
      style={{ scale, opacity }}
      className="fill-none stroke-teal stroke-2"
      vectorEffect="non-scaling-stroke"
    />
  );
}

function Website({ x, y }: Point) {
  return (
    <g className="fill-surface stroke-line-strong">
      <rect x={x - 9} y={y - 7} width={18} height={14} rx={3} />
      <path d={`M${x - 9} ${y - 2.5}h18`} />
    </g>
  );
}

/** How far a shop has turned from a website into an agent. It starts when the wave reaches it. */
function useMet({ beats, run, time }: SearchView, index: number) {
  const spot = spotOf(run, index);
  const met = spanOf(beats, "find").start + (Math.hypot(spot.x - HUB.x, spot.y - HUB.y) / REACH) * WAVE_MS;
  return useShare(time, met, met + 260);
}

function Unmet({ view, index }: { view: SearchView; index: number }) {
  const opacity = useTransform(useMet(view, index), (value) => 1 - value);
  return (
    <m.g style={{ opacity }}>
      <Website {...spotOf(view.run, index)} />
    </m.g>
  );
}

/** Rings that leave the chosen shop after the check. They end before its name and price begin, which move away for them. */
function Halo({ time, start }: { time: MotionValue<number>; start: number }) {
  const share = useTransform(time, (now) => (now < start ? 1 : ((now - start) % HALO_MS) / HALO_MS));
  const scale = useTransform(share, (value) => 1 + value * 0.5);
  const opacity = useTransform(share, (value) => (1 - value) * 0.7);
  return (
    <m.span data-halo="" style={{ scale, opacity }} className="absolute -top-7 -left-7 size-14 rounded-control border-2 border-teal" />
  );
}

function Shop({ view, index }: { view: SearchView; index: number }) {
  const { example, run, reached } = view;
  const spot = spotOf(run, index);
  const state = shopState(view, index);
  const shop = shopAt(example, index);
  const Icon = ICONS[example.id];
  const grown = useMet(view, index);
  const scale = useTransform(grown, (value) => 0.28 + value * 0.72 + Math.sin(value * Math.PI) * 0.12);
  const out = state === "over" || state === "full";
  return (
    <div className="absolute size-0" style={place(spot)}>
      {state === "won" ? <Halo time={view.time} start={spanOf(view.beats, "check").end} /> : null}
      <m.span
        style={{ scale, opacity: grown }}
        className={cn(
          "absolute -top-7 -left-7 flex size-14 items-center justify-center rounded-control transition-colors duration-move",
          state === "won"
            ? "bg-teal text-surface"
            : out
              ? "border border-line-strong bg-stage text-muted"
              : "bg-surface text-ink shadow-panel",
        )}
      >
        <span>{state === "won" && reached("done") ? <Check className="size-6" /> : <Icon className="size-6" />}</span>
      </m.span>
      <m.span
        style={{ opacity: grown }}
        className={cn(
          "absolute left-0 block -translate-x-1/2 rounded-control bg-stage px-2 text-center whitespace-nowrap transition-[translate] duration-enter ease-out",
          // On the far side of the line to XVOIS, so the words never cover it.
          spot.y < HUB.y ? "bottom-8" : "top-8",
          state === "won" && (spot.y < HUB.y ? "-translate-y-4" : "translate-y-4"),
        )}
      >
        <span className={cn("block text-note", out ? "text-muted" : "text-ink")}>{shop.name}</span>
        <span
          className={cn(
            "mt-0.5 inline-block font-medium tabular-nums transition-[opacity,scale] duration-move ease-out",
            state === "idle" || state === "asked" ? "scale-50 opacity-0" : "scale-100 opacity-100",
            state === "over" ? "text-copper line-through" : out ? "text-muted line-through" : "text-teal-ink",
          )}
        >
          <ExampleText>{`$${shop.price}`}</ExampleText>
        </span>
      </m.span>
    </div>
  );
}

/** Who talks to whom, at the same moments as the log. Everything here is also written there, so it is hidden from screen readers. */
export function SearchMap({ view, className }: { view: SearchView; className?: string }) {
  const { example, beats, run, time, reached } = view;
  const find = spanOf(beats, "find");
  const ask = spanOf(beats, "ask");
  const quote = spanOf(beats, "quote");
  const check = spanOf(beats, "check");
  const winner = winnerOf(example);
  const best = spotOf(run, winner);
  const middle = (quote.start + quote.end) / 2;
  const checked = useShare(time, check.start, check.end - 200);
  const turn = useTransform(time, (now) => (now / 1_600) * 360);
  return (
    <div aria-hidden="true" className={cn("relative aspect-5/6", className)}>
      <svg aria-hidden="true" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} className="absolute inset-0 size-full overflow-visible">
        {SITES.map(([x, y]) => (
          <Website key={`${x}-${y}`} x={x} y={y} />
        ))}
        {/* Until the wave arrives, a shop with an agent looks like any other website. */}
        {example.shops.map((shop, index) => (
          <Unmet key={shop.name} view={view} index={index} />
        ))}
        {example.shops.map((shop, index) => {
          const spot = spotOf(run, index);
          const state = shopState(view, index);
          return (
            <line
              key={shop.name}
              x1={HUB.x}
              y1={HUB.y}
              x2={spot.x}
              y2={spot.y}
              strokeDasharray={state === "over" || state === "full" ? "2 6" : undefined}
              className={cn(
                "transition-[opacity,stroke] duration-enter ease-out",
                state === "won" ? "stroke-teal stroke-3" : "stroke-line-strong stroke-1",
                reached("ask") ? "opacity-100" : "opacity-0",
              )}
            />
          );
        })}
        <Wave time={time} start={find.start} />
        <Wave time={time} start={find.start + 220} />
        {example.shops.map((shop, index) => {
          const spot = spotOf(run, index);
          const answer = ask.start + shop.takes;
          return (
            <g key={shop.name}>
              <Pulse time={time} from={HUB} to={spot} start={ask.start} end={answer} every={800} className="fill-ink" />
              <Pulse
                time={time}
                from={spot}
                to={HUB}
                start={answer}
                end={answer + 500}
                className={overBudget(example, shop) ? "fill-copper" : "fill-teal"}
              />
            </g>
          );
        })}
        <Pulse time={time} from={HUB} to={best} start={quote.start} end={middle} className="fill-ink" />
        <Pulse time={time} from={best} to={HUB} start={middle} end={quote.end} className="fill-teal" />
        <circle cx={HUB.x} cy={HUB.y} r={44} className="fill-surface stroke-line" />
        {/* Work in progress turns around the middle. A checked signature closes the ring. */}
        <m.circle
          cx={HUB.x}
          cy={HUB.y}
          r={44}
          pathLength={100}
          strokeDasharray="22 78"
          style={{ rotate: turn }}
          className={cn(
            "fill-none stroke-ink stroke-3 transition-opacity duration-move",
            reached("read") && !reached("check") ? "opacity-100" : "opacity-0",
          )}
        />
        <m.circle
          cx={HUB.x}
          cy={HUB.y}
          r={44}
          style={{ pathLength: checked, opacity: useTransform(checked, (value) => (value > 0 ? 1 : 0)) }}
          className="fill-none stroke-teal stroke-3"
        />
      </svg>
      <span className="absolute -translate-1/2" style={place(HUB)}>
        <XvoisMark width={48} />
      </span>
      {example.shops.map((shop, index) => (
        <Shop key={shop.name} view={view} index={index} />
      ))}
    </div>
  );
}

const TILE: Record<ShopState, string> = {
  idle: "bg-surface text-muted",
  asked: "bg-surface text-ink",
  fits: "bg-teal-tint text-teal-ink",
  over: "bg-copper-tint text-copper",
  full: "bg-copper-tint text-copper",
  won: "bg-teal text-surface",
};

/** The map as one short row, for screens without room for it. */
export function SearchRow({ view, className }: { view: SearchView; className?: string }) {
  const { example, beats, time, reached } = view;
  const ask = spanOf(beats, "ask");
  const Icon = ICONS[example.id];
  return (
    <div aria-hidden="true" className={cn("flex items-center gap-2", className)}>
      <XvoisMark width={24} />
      {example.shops.map((shop, index) => (
        <span key={shop.name} className="flex flex-1 items-center gap-2">
          <Track time={time} start={ask.start} end={ask.start + shop.takes} />
          <span
            className={cn(
              "flex size-6 shrink-0 items-center justify-center rounded-full transition-[background-color,color,scale] duration-move ease-out",
              reached("ask") ? "scale-100" : "scale-75",
              TILE[shopState(view, index)],
            )}
          >
            <Icon className="size-3.5" />
          </span>
        </span>
      ))}
    </div>
  );
}

function Track({ time, start, end }: { time: MotionValue<number>; start: number; end: number }) {
  const share = useTransform(time, (now) => (now < start || now >= end ? 0 : ((now - start) % 800) / 800));
  const x = useTransform(share, (value) => `${value * 100}%`);
  const opacity = useTransform(share, (value) => (value > 0 ? 1 : 0));
  return (
    <span className="relative h-px flex-1 bg-line-strong">
      <m.span style={{ x, opacity }} className="absolute -top-1 left-0 block w-full">
        <span className="block size-2 rounded-full bg-ink" />
      </m.span>
    </span>
  );
}
