"use client";

import { BadgeCheck, Bot, Check, Mail, Store, X } from "lucide-react";
import { type MotionValue, useTransform } from "motion/react";
import * as m from "motion/react-m";
import type { ReactNode } from "react";
import { SceneFrame, useScene, useShare, useTrack } from "@/components/home/scene";
import { ExampleText } from "@/components/home/section";
import { Stage } from "@/components/page-container";
import { AGENTS_BEATS, AGENTS_STEP_OF, CALL, CARD, COPY, QUESTION, QUOTE } from "@/lib/agents-scene";
import { AGENTS_STEPS } from "@/lib/plain-language";
import type { Track } from "@/lib/scene-beats";
import { cn } from "@/lib/utils";

const RUNS = [AGENTS_BEATS];
type Time = MotionValue<number>;

/** The made-up signature of the scene: how high each bar is, and where it goes when the pattern falls apart. */
const BARS = [9, 17, 6, 21, 13, 24, 8, 15, 22, 11, 5, 19, 14, 23, 7, 18, 10, 20, 12, 24, 6, 16, 21, 9].map((height, index) => ({
  height,
  fall: ((index * 37) % 19) - 9,
  turn: ((index * 53) % 81) - 40,
  key: index,
}));

/** Moves along the width of the picture, so one track fits every screen. */
const useAcross = (time: Time, track: Track) => useTransform(useTrack(time, track), (value) => `${value.toFixed(3)}cqw`);

function Pattern({ className, children }: { className?: string; children?: ReactNode }) {
  return (
    <span className={cn("flex h-6 items-center justify-between", className)}>
      {children ?? BARS.map(({ key, height }) => <span key={key} style={{ height }} className="w-0.5 rounded-full bg-current" />)}
    </span>
  );
}

/** One bar of a signature that no longer fits. */
function LooseBar({ broken, bar }: { broken: MotionValue<number>; bar: (typeof BARS)[number] }) {
  const y = useTransform(broken, (value) => value * bar.fall);
  const rotate = useTransform(broken, (value) => value * bar.turn);
  return <m.span style={{ height: bar.height, y, rotate }} className="w-0.5 rounded-full bg-current" />;
}

function Agent({ side, name, children }: { side: "left" | "right"; name: string; children: ReactNode }) {
  return (
    <div
      className={cn(
        "absolute top-0 z-10 flex w-28 -translate-x-1/2 flex-col items-center gap-2",
        side === "left" ? "left-[14%]" : "left-[86%]",
      )}
    >
      <span className="flex size-14 items-center justify-center rounded-full bg-surface shadow-panel sm:size-16">{children}</span>
      <span className="text-center text-note text-ink">{name}</span>
    </div>
  );
}

/** Something that one agent sends to the other. */
function Sent({ time, track, className, children }: { time: Time; track: typeof CARD; className: string; children: ReactNode }) {
  const shown = useTrack(time, track.shown);
  const scale = useTransform(shown, (value) => 0.4 + value * 0.6);
  // Above the line and not on it, so the line stays whole.
  const y = useTransform(shown, (value) => value * -28);
  return (
    <m.div style={{ x: useAcross(time, track.x), opacity: shown, scale, y }} className="absolute top-7 left-0 sm:top-8">
      <span
        className={cn(
          "absolute flex -translate-1/2 items-center gap-2 rounded-control px-3 py-2 font-medium whitespace-nowrap shadow-panel",
          className,
        )}
      >
        {children}
      </span>
    </m.div>
  );
}

/** Three waves from the buyer. The seller hears them and answers. */
function Call({ time, delay }: { time: Time; delay: number }) {
  const share = useShare(time, CALL.start + delay, CALL.end + delay);
  const x = useTransform(share, (value) => `${14 + value * 66}cqw`);
  const opacity = useTransform(share, (value) => (value === 0 || value === 1 ? 0 : 1 - value * 0.5));
  return <m.span style={{ x, opacity }} className="absolute top-3 left-0 h-8 w-4 rounded-full border-r-3 border-ink sm:top-4" />;
}

/** The key comes down on the signature. When both have the same shape, the quote is real. */
function Key({ time, way, shown }: { time: Time; way: Track; shown: Track }) {
  const y = useTransform(useTrack(time, way), (value) => (value - 1) * 28);
  return (
    <m.span
      style={{ y, opacity: useTrack(time, shown) }}
      className="absolute inset-x-3 bottom-13 rounded-control outline-2 outline-ink sm:inset-x-4"
    >
      <Pattern className="px-2 text-ink" />
    </m.span>
  );
}

const PAPER = "absolute top-0 flex w-32 -translate-x-1/2 flex-col rounded-control bg-surface shadow-panel sm:w-60";

function Quote({ time }: { time: Time }) {
  const worked = useTrack(time, QUOTE.worked);
  const checked = useTrack(time, QUOTE.checked);
  return (
    <m.div style={{ x: useAcross(time, QUOTE.x), opacity: useTrack(time, QUOTE.shown) }} className="absolute top-36 left-0 z-10">
      <div className={cn(PAPER, "h-50 p-3 sm:p-4")}>
        <span className="truncate text-note text-muted">
          <span className="max-sm:hidden">Team plan,</span> 50 users
        </span>
        <span className="relative mt-2 h-12">
          <m.span
            style={{ opacity: useTransform(worked, (value) => 1 - value) }}
            className="absolute inset-0 flex items-center justify-center text-lead font-medium sm:text-heading"
          >
            <m.span style={{ x: useTransform(worked, (value) => value * 16) }}>
              <ExampleText>$10</ExampleText>
            </m.span>
            <span className="px-2 text-muted">×</span>
            <m.span style={{ x: useTransform(worked, (value) => value * -16) }}>50</m.span>
          </m.span>
          <m.span
            style={{ opacity: worked, scale: useTransform(worked, (value) => 0.7 + value * 0.3) }}
            className="display absolute inset-0 flex items-center justify-center text-title"
          >
            <span>
              <ExampleText>$500</ExampleText>
            </span>
          </m.span>
        </span>
        <span className="relative mt-auto mb-3 block">
          <m.span
            style={{ clipPath: useTransform(useTrack(time, QUOTE.signed), (value) => `inset(0 ${((1 - value) * 100).toFixed(1)}% 0 0)`) }}
            className="block"
          >
            <Pattern className="px-2 text-teal" />
          </m.span>
        </span>
        <span className="relative flex h-6 items-center justify-center">
          <m.span style={{ opacity: checked, scale: checked }} className="flex items-center gap-1 font-medium text-teal-ink">
            <BadgeCheck className="size-5" />
            Verified
          </m.span>
        </span>
        <Key time={time} way={QUOTE.key} shown={QUOTE.keyShown} />
      </div>
    </m.div>
  );
}

function Copy({ time }: { time: Time }) {
  const changed = useTrack(time, COPY.changed);
  const broken = useTrack(time, COPY.broken);
  return (
    <m.div style={{ x: useAcross(time, COPY.x), opacity: useTrack(time, COPY.shown) }} className="absolute top-36 left-0">
      <div className={cn(PAPER, "h-50 p-3 sm:p-4")}>
        <m.span style={{ opacity: broken }} className="absolute inset-0 rounded-control outline-2 -outline-offset-2 outline-danger" />
        <span className="truncate text-note text-muted">
          <span className="max-sm:hidden">Team plan,</span> 50 users
        </span>
        <span className="display relative mt-2 flex h-12 items-center justify-center text-title">
          <span className="relative">
            <span className="invisible">
              <ExampleText>$500</ExampleText>
            </span>
            <m.span
              style={{ y: useTransform(changed, (value) => value * -20), opacity: useTransform(changed, (value) => 1 - value) }}
              className="absolute inset-0"
            >
              <ExampleText>$500</ExampleText>
            </m.span>
            <m.span
              style={{ y: useTransform(changed, (value) => (1 - value) * 20), opacity: changed }}
              className="absolute inset-0 text-danger"
            >
              <ExampleText>$900</ExampleText>
            </m.span>
          </span>
        </span>
        <span className="relative mt-auto mb-3 block">
          <m.span style={{ opacity: useTransform(broken, (value) => 1 - value) }} className="absolute inset-0">
            <Pattern className="px-2 text-teal" />
          </m.span>
          <m.span style={{ opacity: broken }} className="block">
            <Pattern className="px-2 text-danger">
              {BARS.map((bar) => (
                <LooseBar key={bar.key} bar={bar} broken={broken} />
              ))}
            </Pattern>
          </m.span>
        </span>
        <span className="relative flex h-6 items-center justify-center">
          <m.span style={{ opacity: broken, scale: broken }} className="flex items-center gap-1 font-medium text-danger">
            <X className="size-5" />
            Not valid
          </m.span>
        </span>
        <Key time={time} way={COPY.key} shown={COPY.keyShown} />
      </div>
    </m.div>
  );
}

/** Messages go from one side to the other, and the quote stays until it has been checked twice. */
export function AgentsStory() {
  const scene = useScene(RUNS);
  const { time } = scene;
  const { phase } = AGENTS_BEATS[scene.beat] ?? { phase: "hold" as const };
  const step = AGENTS_STEP_OF[phase];
  return (
    <div className="mt-12">
      <SceneFrame
        scene={scene}
        summary="An example. A buyer’s agent finds a seller’s agent and asks for a price. The seller works it out, signs the quote and sends it. The signature fits, so the price is verified. Then somebody changes the price in a copy, and the signature no longer fits."
      >
        <Stage>
          <div aria-hidden="true" className="relative h-88 [container-type:inline-size]">
            {/* A little lower on a phone, so a message above the line stays inside the picture. */}
            <div className="absolute inset-x-0 top-4 sm:top-0">
              <span className="absolute top-7 left-[14%] w-[72%] border-t border-dashed border-line-strong sm:top-8" />
              <Call time={time} delay={0} />
              <Call time={time} delay={180} />
              <Call time={time} delay={360} />
              <Sent time={time} track={CARD} className="bg-surface">
                <Store className="size-4 shrink-0" />
                <span className="max-sm:text-note">software.example</span>
                <Check className="size-4 shrink-0 text-teal max-sm:hidden" />
              </Sent>
              <Sent time={time} track={QUESTION} className="bg-ink text-surface">
                <Mail className="size-4 shrink-0" />
                <span>
                  <span className="max-sm:hidden">A price for</span> 50 users?
                </span>
              </Sent>
              <Agent side="left" name="Buyer’s agent">
                <Bot className="size-7" />
              </Agent>
              <Agent side="right" name="Your agent">
                <Store className="size-7" />
              </Agent>
            </div>
            {/* Where the two quotes will be, so the picture has its shape from the start. */}
            {["left-[26%]", "left-[74%]"].map((left) => (
              <span
                key={left}
                className={cn(
                  "absolute top-36 h-50 w-32 -translate-x-1/2 rounded-control border border-dashed border-line-strong opacity-50 sm:w-60",
                  left,
                )}
              />
            ))}
            <Copy time={time} />
            <Quote time={time} />
          </div>
        </Stage>
      </SceneFrame>
      <ol className="mt-8 grid gap-4 sm:grid-cols-2 sm:gap-8 lg:grid-cols-5">
        {AGENTS_STEPS.map(({ title, detail }, index) => (
          <li key={title} className="relative border-t pt-4">
            <span
              aria-hidden="true"
              className={cn(
                "absolute inset-x-0 -top-px h-0.5 origin-left bg-ink transition-transform duration-enter ease-out",
                step > index ? "scale-x-100" : "scale-x-0",
              )}
            />
            <h3 className="font-medium">{title}</h3>
            <p className="mt-1 text-muted">{detail}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}
