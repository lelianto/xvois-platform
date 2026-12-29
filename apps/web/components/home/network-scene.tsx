"use client";

import { BadgeCheck } from "lucide-react";
import Image from "next/image";
import { AnimatePresence, type MotionValue, useTransform } from "motion/react";
import * as m from "motion/react-m";
import { type Scene, SceneFrame, useScene } from "@/components/home/scene";
import { ExampleText } from "@/components/home/section";
import { XvoisMark } from "@/components/xvois-mark";
import { type AgentBrand, FEW_BRANDS, INNER_BRANDS, OUTER_BRANDS } from "@/lib/agent-brands";
import {
  askerAt,
  BUBBLE,
  EXCHANGE_MS,
  EXCHANGES,
  INNER_RADIUS,
  innerShareAt,
  LINE_DOTS,
  NETWORK_BEATS,
  NETWORK_ROUND_MS,
  type NetworkPhase,
  onRing,
  OPENS_MS,
  PHONE_DOTS,
  shareAt,
  TURN_MS,
} from "@/lib/network-scene";
import { spanOf } from "@/lib/scene-beats";
import { cn } from "@/lib/utils";

const PHASES: readonly NetworkPhase[] = ["ask", "in", "work", "out", "hold"];
const ONE = NETWORK_BEATS.filter(({ exchange }) => exchange === 0);
const SPANS = { in: spanOf(ONE, "in"), work: spanOf(ONE, "work"), out: spanOf(ONE, "out") };
/** How long one of the quiet messages takes. */
const DRIFT_MS = 3_600;

/** The sizes of a ring are CSS variables, so the same picture fits a phone before any script runs. */
interface Ring {
  brands: readonly AgentBrand[];
  /** How far round agent `index` is at a moment since the start. */
  at: (index: number, now: number) => number;
  radius: string;
}
const turning = (count: number) => (index: number, now: number) => shareAt(index, count, now, TURN_MS);
const OUTER: Ring = { brands: OUTER_BRANDS, at: turning(OUTER_BRANDS.length), radius: "var(--r)" };
const INNER: Ring = {
  brands: INNER_BRANDS,
  at: (index, now) => innerShareAt(index, INNER_BRANDS.length, now, OUTER_BRANDS.length),
  radius: `var(--r) * ${INNER_RADIUS}`,
};
const FEW: Ring = { brands: FEW_BRANDS, at: turning(FEW_BRANDS.length), radius: "var(--r)" };

/** Milliseconds since the picture started to move. Each round has a clock of its own, and the rings must not jump between them. */
const sinceStart = (scene: Scene) => (scene.round - 1) * NETWORK_ROUND_MS;

/** A place between the middle (0) and an agent on its ring (1), as the two halves of a transform. */
function usePlace(scene: Scene, ring: Ring, index: number, reach: (now: number) => number) {
  const start = sinceStart(scene);
  const along = (now: number, axis: "x" | "y") =>
    `calc(${ring.radius} * ${(onRing(ring.at(index, start + now))[axis] * reach(now)).toFixed(4)})`;
  const x = useTransform(scene.time, (now) => along(now, "x"));
  const y = useTransform(scene.time, (now) => along(now, "y"));
  return { x, y };
}

const CENTRE = "absolute top-1/2 left-1/2";

function Agent({ scene, ring, index, asks }: { scene: Scene; ring: Ring; index: number; asks: boolean }) {
  const place = usePlace(scene, ring, index, () => 1);
  const brand = ring.brands[index] as AgentBrand;
  return (
    <m.div style={place} className={cn(CENTRE, asks && "z-10")}>
      <span
        className={cn(
          "absolute flex size-10 -translate-1/2 items-center justify-center overflow-clip rounded-full bg-surface outline-2 -outline-offset-1 transition-[scale,outline-color] duration-move ease-out",
          asks ? "outline-ink max-sm:scale-90 sm:scale-110" : "shadow-panel outline-transparent max-sm:scale-80",
        )}
      >
        <Image
          src={brand.src}
          alt=""
          width={brand.width}
          height={brand.height}
          unoptimized
          loading="eager"
          className={cn("shrink-0", brand.named && "object-cover object-left")}
          style={{ maxWidth: "none", width: brand.width, height: brand.height }}
        />
      </span>
    </m.div>
  );
}

/** The quiet messages of everyone else: questions go in dark, prices come out in teal. */
function Drift({ scene, ring, index }: { scene: Scene; ring: Ring; index: number }) {
  const start = sinceStart(scene);
  const asks = index % 2 === 0;
  const share = (now: number) => {
    const at = ((start + now) / DRIFT_MS + index * 0.37) % 1;
    return at < 0 ? at + 1 : at;
  };
  const place = usePlace(scene, ring, index, (now) => 0.24 + 0.66 * (asks ? 1 - share(now) : share(now)));
  const opacity = useTransform(scene.time, (now) => Math.min(share(now) * 6, (1 - share(now)) * 6, 1));
  return (
    <m.div style={{ ...place, opacity }} className={CENTRE}>
      <span className={cn("absolute size-1.5 -translate-1/2 rounded-full", asks ? "bg-line-strong" : "bg-teal")} />
    </m.div>
  );
}

function Dot(props: { scene: Scene; ring: Ring; index: number; reach: number; start: number; className?: string }) {
  const { scene, ring, index, reach, start, className } = props;
  const place = usePlace(scene, ring, index, () => reach);
  const way = (reach - 0.18) / 0.42;
  const asked = start + SPANS.in.start + (SPANS.in.end - SPANS.in.start) * (1 - way);
  const answered = start + SPANS.out.start + (SPANS.out.end - SPANS.out.start) * way;
  const ink = useTransform(scene.time, (now) => (now < start + OPENS_MS ? 0 : now < asked ? 0.3 : 1));
  const teal = useTransform(scene.time, (now) => (now < answered ? 0 : 1));
  return (
    <m.div style={place} className={cn(CENTRE, className)}>
      <m.span style={{ opacity: ink }} className="absolute size-1 -translate-1/2 rounded-full bg-ink" />
      <m.span style={{ opacity: teal }} className="absolute size-1.5 -translate-1/2 rounded-full bg-teal" />
    </m.div>
  );
}

/** The question on its way in, then the price on its way out. */
function Message({ scene, ring, index, start }: { scene: Scene; ring: Ring; index: number; start: number }) {
  const place = usePlace(scene, ring, index, (now) => {
    const at = now - start;
    const inward = Math.min(Math.max((at - SPANS.in.start) / (SPANS.in.end - SPANS.in.start), 0), 1);
    const outward = Math.min(Math.max((at - SPANS.out.start) / (SPANS.out.end - SPANS.out.start), 0), 1);
    const eased = (value: number) => value * value * (3 - 2 * value);
    return 0.6 - 0.42 * eased(inward) + 0.42 * eased(outward);
  });
  const during = (now: number, { start: from, end }: { start: number; end: number }) => now - start >= from && now - start < end;
  const question = useTransform(scene.time, (now): number => (during(now, SPANS.in) ? 1 : 0));
  const price = useTransform(scene.time, (now): number => (during(now, SPANS.out) ? 1 : 0));
  return (
    <m.div style={place} className={CENTRE}>
      <m.span style={{ opacity: question }} className="absolute size-3 -translate-1/2 rounded-full bg-ink" />
      <m.span style={{ opacity: price }} className="absolute size-4 -translate-1/2 rounded-full bg-teal" />
    </m.div>
  );
}

function Bubble(props: { scene: Scene; ring: Ring; index: number; question: string; price: number; answered: boolean; start: number }) {
  const { scene, ring, index, answered, start } = props;
  const place = usePlace(scene, ring, index, () => 1);
  const x = useTransform(place.x, (value) => `calc(${value} * ${BUBBLE.x})`);
  // An agent asks near the top or near the bottom, so towards the middle is down or up.
  const top = onRing(ring.at(index, sinceStart(scene) + start)).y < 0;
  const y = useTransform(place.y, (value) => `calc(${value} + var(--towards) * ${top ? 1 : -1})`);
  const layer = "col-start-1 row-start-1 flex items-center justify-center gap-1 transition-[opacity,scale] duration-move ease-out";
  return (
    <m.div
      style={{ x, y }}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.25 }}
      className={cn(CENTRE, "z-20")}
    >
      <span
        className={cn(
          "absolute grid -translate-1/2 rounded-control px-3 py-2 font-medium max-sm:text-note whitespace-nowrap shadow-panel transition-[background-color,color,scale] duration-move ease-out",
          answered ? "bg-teal sm:scale-110 text-surface" : "bg-ink text-surface",
        )}
      >
        <span className={cn(layer, answered && "scale-75 opacity-0")}>{props.question}</span>
        <span className={cn(layer, !answered && "scale-75 opacity-0")}>
          <span>
            <ExampleText>{`$${props.price}`}</ExampleText>
          </span>
          <BadgeCheck className="size-4" />
          Verified
        </span>
      </span>
    </m.div>
  );
}

/** XVOIS in the middle. A ring leaves it when a question has arrived. */
function Hub({ time, wave, small }: { time: MotionValue<number>; wave: (now: number) => number; small?: boolean }) {
  const share = useTransform(time, (now) => Math.min(Math.max(wave(now), 0), 1));
  const scale = useTransform(share, (value) => 1 + value * 0.6);
  const opacity = useTransform(share, (value) => (value > 0 ? 1 - value : 0));
  const size = small ? "size-16" : "size-16 sm:size-20";
  return (
    <div className={CENTRE}>
      <span className={cn("absolute block -translate-1/2", size)}>
        <m.span style={{ scale, opacity }} className="block size-full rounded-full border-2 border-teal" />
      </span>
      <span className={cn("absolute flex -translate-1/2 items-center justify-center rounded-full bg-surface shadow-panel", size)}>
        <XvoisMark width={small ? 36 : 44} />
      </span>
    </div>
  );
}

function Line({ ring, className }: { ring: Ring; className?: string }) {
  return (
    <span
      style={{ width: `calc(2 * ${ring.radius})`, height: `calc(2 * ${ring.radius})` }}
      className={cn(CENTRE, "-translate-1/2 rounded-full border border-line-strong opacity-30", className)}
    />
  );
}

/** The quiet messages stay away from the bubble, so nothing passes behind its words. */
const near = (index: number, asker: number) => [0, 1, OUTER_BRANDS.length - 1].includes(Math.abs(index - asker));

/** Many agents around one place. They take turns to ask, and each one gets a price with proof. */
export function NetworkScene() {
  const scene = useScene(NETWORK_RUNS);
  const beat = NETWORK_BEATS[scene.beat] ?? NETWORK_BEATS[0];
  const exchange = beat?.exchange ?? 0;
  const phase = PHASES.indexOf(beat?.phase ?? "ask");
  const start = exchange * EXCHANGE_MS;
  const asker = askerAt(OUTER_BRANDS.length, sinceStart(scene) + start, exchange);
  const talk = EXCHANGES[scene.run]?.[exchange] ?? EXCHANGES[0]?.[0];
  return (
    <SceneFrame
      scene={scene}
      summary="An example. Many AI agents move around XVOIS. One after another they send a question about a price, and each gets back a price that it can verify."
    >
      <div
        aria-hidden="true"
        className="relative h-96 overflow-clip rounded-panel bg-stage [--r:min(10rem,50cqw_-_1.375rem)] [--towards:38px] [container-type:inline-size] sm:h-128 sm:rounded-stage sm:[--r:min(13rem,50cqw_-_1.75rem)] sm:[--towards:44px]"
      >
        <Line ring={OUTER} />
        <Line ring={INNER} className="max-sm:hidden" />
        {OUTER_BRANDS.map(({ name }, index) => (near(index, asker) ? null : <Drift key={name} scene={scene} ring={OUTER} index={index} />))}
        {LINE_DOTS.map((reach, order) => (
          <Dot
            key={reach}
            className={cn(order >= PHONE_DOTS && "max-sm:hidden")}
            scene={scene}
            ring={OUTER}
            index={asker}
            reach={reach}
            start={start}
          />
        ))}
        <Message scene={scene} ring={OUTER} index={asker} start={start} />
        <Hub time={scene.time} wave={(now) => (now - start - SPANS.work.start) / 900} />
        <div className="max-sm:hidden">
          {INNER_BRANDS.map(({ name }, index) => (
            <Agent key={name} scene={scene} ring={INNER} index={index} asks={false} />
          ))}
        </div>
        {OUTER_BRANDS.map(({ name }, index) => (
          <Agent key={name} scene={scene} ring={OUTER} index={index} asks={index === asker} />
        ))}
        <AnimatePresence initial={false}>
          {talk ? (
            <Bubble
              key={`${scene.round}-${exchange}`}
              scene={scene}
              ring={OUTER}
              index={asker}
              {...talk}
              start={start}
              answered={phase >= PHASES.indexOf("hold")}
            />
          ) : null}
        </AnimatePresence>
      </div>
      <p className="mt-3 px-4 text-note font-medium">Made for many kinds of AI agents</p>
    </SceneFrame>
  );
}

const NETWORK_RUNS = EXCHANGES.map(() => NETWORK_BEATS);
const SMALL_RUNS = [[{ ms: NETWORK_ROUND_MS }]];

/** The same picture, small and without words, for the end of the page. */
export function SmallNetwork() {
  const scene = useScene(SMALL_RUNS);
  return (
    <SceneFrame scene={scene} summary="AI agents move around XVOIS. Questions go in, and prices come out.">
      <div aria-hidden="true" className="relative h-72 overflow-clip rounded-panel bg-stage [--r:7rem] sm:rounded-stage">
        <Line ring={FEW} />
        {/* Wider rings that run out of the picture. */}
        <Line ring={{ ...FEW, radius: "var(--r) * 2" }} />
        <Line ring={{ ...FEW, radius: "var(--r) * 3" }} />
        {FEW_BRANDS.map(({ name }, index) => (
          <Drift key={name} scene={scene} ring={FEW} index={index} />
        ))}
        <Hub small time={scene.time} wave={(now) => (now % 4_000) / 1_200} />
        {FEW_BRANDS.map(({ name }, index) => (
          <Agent key={name} scene={scene} ring={FEW} index={index} asks={false} />
        ))}
      </div>
    </SceneFrame>
  );
}
