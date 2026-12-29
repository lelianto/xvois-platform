"use client";

import { BadgeCheck, Bot, Check, Globe, MousePointer2 } from "lucide-react";
import { type MotionValue, useTransform } from "motion/react";
import * as m from "motion/react-m";
import { type Scene, SceneFrame, useScene, useTrack } from "@/components/home/scene";
import { ExampleText } from "@/components/home/section";
import { StoryStep } from "@/components/home/story";
import { Stage } from "@/components/page-container";
import { Badge } from "@/components/ui/badge";
import { WEBSITE_STEPS } from "@/lib/plain-language";
import { along } from "@/lib/scene-beats";
import { priceTracks, ringAt, SHAPE, TRACKS, TYPING, WEBSITE, WEBSITE_BEATS, WEBSITE_STEP_OF } from "@/lib/website-scene";

const RUNS = [WEBSITE_BEATS];
type Time = MotionValue<number>;

/** What a visitor sees on the page around the prices. */
function PageLines({ time }: { time: Time }) {
  return (
    <m.div style={{ opacity: useTrack(time, TRACKS.page) }} className="absolute inset-0">
      <span className="absolute inset-x-0 top-12 border-t" />
      <span className="absolute top-20 left-6 h-4 w-1/2 rounded-full bg-line" />
      <span className="absolute top-27 left-6 h-2 w-2/3 rounded-full bg-line" />
      <span className="absolute top-32 left-6 h-2 w-1/3 rounded-full bg-line" />
      <span className="absolute inset-x-6 top-80 h-2 rounded-full bg-line" />
      <span className="absolute top-85 left-6 h-2 w-3/5 rounded-full bg-line" />
      <span className="absolute top-90 left-6 h-2 w-2/5 rounded-full bg-line" />
    </m.div>
  );
}

function Price({ time, index }: { time: Time; index: number }) {
  const price = WEBSITE.prices[index] ?? WEBSITE.prices[0];
  const tracks = priceTracks(index);
  return (
    <m.div
      style={{ y: useTrack(time, tracks.y), scale: useTrack(time, tracks.scale), opacity: useTrack(time, tracks.shown) }}
      className="absolute inset-x-8 top-0 flex h-11 items-center gap-3 px-3 sm:inset-x-12"
    >
      <m.span style={{ opacity: useTrack(time, tracks.marked) }} className="absolute inset-0 rounded-control bg-stage" />
      <span className="relative min-w-0 flex-1 truncate">{price.name}</span>
      <span className="relative font-medium">
        <ExampleText>{price.price}</ExampleText>
      </span>
      <m.span style={{ opacity: useTrack(time, TRACKS.data) }} className="relative size-5 rounded-full border border-line-strong">
        <m.span
          style={{ scale: useTrack(time, tracks.checked) }}
          className="absolute -inset-px flex items-center justify-center rounded-full bg-teal text-surface"
        >
          <Check className="size-3.5" />
        </m.span>
      </m.span>
    </m.div>
  );
}

function Address({ time }: { time: Time }) {
  const text = useTransform(time, (now) => {
    const share = (now - TYPING.start) / (TYPING.end - TYPING.start);
    return WEBSITE.address.slice(0, Math.max(0, Math.ceil(share * WEBSITE.address.length)));
  });
  return (
    <m.div
      style={{ y: useTrack(time, TRACKS.addressY), opacity: useTrack(time, TRACKS.address) }}
      className="absolute inset-x-0 top-0 flex h-12 items-center gap-3 px-12"
    >
      <Globe className="size-4 shrink-0 text-muted" />
      <span className="font-medium">
        <m.span>{text}</m.span>
        <span className="ml-0.5 inline-block h-4 w-0.5 translate-y-0.5 bg-ink" />
      </span>
    </m.div>
  );
}

/** The one thing in the picture. Its outline is a clip, so a bar, a page and an agent are the same element. */
function Changing({ time }: { time: Time }) {
  const clipPath = useTransform(time, (now) => {
    const edge = (name: keyof typeof SHAPE) => along(SHAPE[name], now).toFixed(2);
    const side = `calc(${edge("x")}% + ${edge("inset")}px)`;
    return `inset(${edge("top")}px ${side} ${edge("bottom")}px ${side} round ${edge("round")}px)`;
  });
  const face = useTrack(time, TRACKS.face);
  return (
    <m.div style={{ clipPath }} className="absolute inset-0 bg-surface">
      <PageLines time={time} />
      <Address time={time} />
      <m.span
        style={{ y: useTrack(time, TRACKS.scanY), opacity: useTrack(time, TRACKS.scan) }}
        className="absolute inset-x-0 -top-12 h-12 border-b-2 border-ink bg-stage/60"
      />
      {WEBSITE.prices.map(({ name }, index) => (
        <Price key={name} time={time} index={index} />
      ))}
      <m.div style={{ opacity: useTrack(time, TRACKS.button) }} className="absolute inset-x-0 top-72 flex justify-center">
        <m.span
          style={{ scale: useTrack(time, TRACKS.press) }}
          className="flex h-11 items-center rounded-full bg-ink px-6 font-medium text-surface"
        >
          Approve
        </m.span>
      </m.div>
      <m.span style={{ opacity: face, scale: face }} className="absolute inset-x-0 top-15 flex justify-center">
        <Bot className="size-14" strokeWidth={1.5} />
      </m.span>
    </m.div>
  );
}

function Pointer({ time }: { time: Time }) {
  return (
    <m.span
      style={{ x: useTrack(time, TRACKS.pointerX), y: useTrack(time, TRACKS.pointerY), opacity: useTrack(time, TRACKS.pointer) }}
      className="absolute top-79 left-1/2"
    >
      <MousePointer2 className="size-6 fill-ink stroke-surface" />
    </m.span>
  );
}

/** What is around the agent once it is live: its name, the first question, and the price that comes out of it. */
function Talk({ time }: { time: Time }) {
  const way = useTrack(time, TRACKS.answerWay);
  const ring = useTransform(time, ringAt);
  return (
    <>
      <m.span
        style={{
          scale: useTransform(ring, (value) => 1 + value * 0.6),
          opacity: useTransform(ring, (value) => (value > 0 ? 1 - value : 0)),
        }}
        className="absolute top-8 left-1/2 size-28 -translate-x-1/2 rounded-full border-2 border-teal"
      />
      <m.div style={{ opacity: useTrack(time, TRACKS.label) }} className="absolute inset-x-0 top-40 flex flex-col items-center gap-2">
        <span className="font-medium">{WEBSITE.address}</span>
        <Badge variant="success">Live</Badge>
      </m.div>
      <m.p
        style={{ x: useTrack(time, TRACKS.questionX), opacity: useTrack(time, TRACKS.question) }}
        className="absolute top-64 left-0 rounded-control bg-ink px-4 py-3 text-surface sm:left-6"
      >
        {WEBSITE.question}
      </m.p>
      <m.p
        style={{
          x: useTransform(way, (value) => `${(value - 1) * 40}%`),
          y: useTransform(way, (value) => (value - 1) * 240),
          scale: useTransform(way, (value) => 0.2 + value * 0.8),
          opacity: useTrack(time, TRACKS.answer),
        }}
        className="absolute top-81 right-0 flex items-center gap-2 rounded-control bg-teal px-4 py-3 font-medium text-surface sm:right-6"
      >
        <BadgeCheck className="size-5 shrink-0" />
        <span>
          <ExampleText>{WEBSITE.answer}</ExampleText>
        </span>
      </m.p>
    </>
  );
}

function Picture({ scene: { time } }: { scene: Scene }) {
  return (
    <div aria-hidden="true" className="relative h-104 overflow-clip">
      <Changing time={time} />
      <Pointer time={time} />
      <Talk time={time} />
    </div>
  );
}

/** The five steps in words, and next to them one website that becomes an agent. */
export function WebsiteStory() {
  const scene = useScene(RUNS);
  const { phase } = WEBSITE_BEATS[scene.beat] ?? { phase: "answer" as const };
  return (
    <div className="mt-12 grid items-center gap-8 lg:grid-cols-2 lg:gap-16">
      <ol className="max-lg:order-last">
        {WEBSITE_STEPS.map(({ title, detail }, index) => (
          <StoryStep key={title} number={index + 1} done={WEBSITE_STEP_OF[phase]}>
            <h3 className="text-heading">{title}</h3>
            <p className="mt-1 max-w-measure text-muted">{detail}</p>
          </StoryStep>
        ))}
      </ol>
      <SceneFrame
        scene={scene}
        className="min-w-0"
        summary="An example. The address of a website is typed in. Its page is read, and three prices come out of it. The owner approves them. The page turns into an agent, which answers its first question with one of these prices."
      >
        <Stage>
          <Picture scene={scene} />
        </Stage>
      </SceneFrame>
    </div>
  );
}
