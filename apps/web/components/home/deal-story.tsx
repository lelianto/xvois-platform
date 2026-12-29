"use client";

import { Check, CheckCircle2 } from "lucide-react";
import { type MotionValue, useTransform } from "motion/react";
import * as m from "motion/react-m";
import type { ReactNode } from "react";
import { SceneFrame, useScene, useTrack } from "@/components/home/scene";
import { ExampleText } from "@/components/home/section";
import { Stage } from "@/components/page-container";
import { QuoteSlip } from "@/components/quote-slip";
import { SignatureStrip } from "@/components/signature-strip";
import { Badge } from "@/components/ui/badge";
import { ACTIVE, DEAL, DEAL_BEATS, GONE, LEAVES, RULE_TICKS, SIGN, TOTAL, TYPING } from "@/lib/deal-scene";
import { EXAMPLE_SIGNATURE } from "@/lib/example-signature";
import type { Track } from "@/lib/scene-beats";

const RUNS = [DEAL_BEATS];
type Time = MotionValue<number>;

function Step({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return (
    <li className="flex min-w-0 flex-col">
      <h3 className="flex items-baseline gap-2 font-medium">
        <span className="text-muted tabular-nums">{number}</span>
        {title}
      </h3>
      <div aria-hidden="true" className="mt-4 flex-1">
        {children}
      </div>
    </li>
  );
}

/** A quiet card that is as tall as the slip next to it. It becomes white while something happens in it. */
function Card({ time, active, children }: { time: Time; active: Track; children: ReactNode }) {
  return (
    <div className="relative h-full rounded-panel bg-surface/60">
      <m.span style={{ opacity: useTrack(time, active) }} className="absolute inset-0 rounded-panel bg-surface shadow-panel" />
      <div className="relative flex h-full flex-col p-4 sm:p-6">{children}</div>
    </div>
  );
}

/** Text that is typed on the clock of the scene. What is still to come keeps its place, so no line ever moves. */
function Typed({ time, text, start, end }: { time: Time; text: string; start: number; end: number }) {
  const count = (now: number) => {
    // The text of the last round, while it fades out.
    if (now <= GONE) return text.length;
    return Math.round(Math.min(Math.max((now - start) / (end - start), 0), 1) * text.length);
  };
  const typed = useTransform(time, (now) => text.slice(0, count(now)));
  const rest = useTransform(time, (now) => text.slice(count(now)));
  const caret = useTransform(time, (now): number => {
    if (now < start - 300 || now > end + 300) return 0;
    return now > start && now < end ? 1 : Math.floor(now / 150) % 2;
  });
  return (
    <m.span style={{ opacity: useTrack(time, LEAVES) }}>
      <m.span>{typed}</m.span>
      <m.span style={{ opacity: caret }} className="absolute mt-1 ml-0.5 h-5 w-0.5 bg-ink" />
      <m.span className="invisible">{rest}</m.span>
    </m.span>
  );
}

function Rule({ time, index }: { time: Time; index: number }) {
  const { term, discount } = DEAL.rules[index] as (typeof DEAL.rules)[number];
  const tick = useTrack(time, RULE_TICKS[index] as Track);
  return (
    <li className="relative -mx-2 flex items-center gap-3 px-2 py-2">
      <m.span style={{ opacity: tick }} className="absolute inset-0 rounded-control bg-teal-tint" />
      <span className="relative size-5 shrink-0 rounded-full border border-line-strong">
        <m.span style={{ scale: tick }} className="absolute -inset-px flex items-center justify-center rounded-full bg-teal text-surface">
          <Check className="size-3.5" />
        </m.span>
      </span>
      <span className="relative min-w-0 flex-1">{term}</span>
      <span className="relative font-medium whitespace-nowrap">{discount}</span>
    </li>
  );
}

/** The three totals stand above each other, and the window moves down with each rule. A row is taller than the window. */
function Total({ time }: { time: Time }) {
  const y = useTransform(useTrack(time, TOTAL), (value) => `${((-value * 100) / DEAL.totals.length).toFixed(2)}%`);
  return (
    <div className="display h-12 overflow-clip text-title">
      <m.div style={{ y }}>
        {DEAL.totals.map((total) => (
          <p key={total} className="flex h-16 items-center pb-4">
            <span>
              <ExampleText>{total}</ExampleText>
            </span>
          </p>
        ))}
      </m.div>
    </div>
  );
}

/** One price request, from the question to the deal. */
export function DealStory() {
  const scene = useScene(RUNS);
  const { time } = scene;
  const { phase } = DEAL_BEATS[scene.beat] ?? { phase: "hold" as const };
  const agreed = useTrack(time, SIGN.agreed);
  const note = useTrack(time, SIGN.note);
  const signedNote = useTrack(time, SIGN.drawn);
  const drawn = useTransform(signedNote, (value) => `inset(0 ${((1 - value) * 100).toFixed(2)}% 0 0)`);
  return (
    <SceneFrame
      scene={scene}
      className="mt-12"
      summary="An example. A buyer with 50 people asks for a lower price. The rules of the seller allow 5% off for 50 users, 10% more for a year paid in advance, and never more than 15%. So the agent says yes, for a year in advance. The total falls by 15%, and the deal is signed."
    >
      <Stage>
        <ol className="grid gap-8 lg:grid-cols-[1fr_1fr_1.25fr]">
          <Step number={1} title="A buyer asks for a better price">
            <Card time={time} active={ACTIVE.request}>
              <p className="text-heading">
                {/* While it is typed the price is one piece of text, which only the finished page must not have. */}
                {phase === "ask" ? (
                  <Typed time={time} text={DEAL.request} {...TYPING.request} />
                ) : (
                  <ExampleText>{DEAL.request}</ExampleText>
                )}
              </p>
              <div className="mt-auto pt-6">
                <p className="text-muted">The price on your website</p>
                <p className="mt-1 text-heading">
                  <ExampleText>$10 per user a month</ExampleText>
                </p>
              </div>
            </Card>
          </Step>
          <Step number={2} title="Your agent applies your rules">
            <Card time={time} active={ACTIVE.rules}>
              <ul className="-my-2 space-y-1">
                {DEAL.rules.map(({ term }, index) => (
                  <Rule key={term} time={time} index={index} />
                ))}
              </ul>
              <div className="mt-auto pt-6">
                <p className="text-muted">Its answer to the buyer</p>
                <p className="mt-1 text-heading">
                  <Typed time={time} text={DEAL.answer} {...TYPING.answer} />
                </p>
              </div>
            </Card>
          </Step>
          <Step number={3} title="You get a deal">
            <QuoteSlip
              title={<p className="font-medium">Team plan, 50 users</p>}
              seller="software.example"
              status={
                <m.span style={{ scale: agreed, opacity: agreed }} className="shrink-0">
                  <Badge variant="success">
                    <CheckCircle2 className="size-4" />
                    Agreed
                  </Badge>
                </m.span>
              }
              total={<Total time={time} />}
              totalNote={
                <m.span style={{ opacity: note }}>
                  <ExampleText>For a year, paid in advance. $6,000 without the discount.</ExampleText>
                </m.span>
              }
              tone="neutral"
              seal={
                <div className="relative">
                  <SignatureStrip tone="neutral" />
                  <m.div style={{ clipPath: drawn }} className="absolute inset-0">
                    <SignatureStrip signature={EXAMPLE_SIGNATURE} tone="success" />
                  </m.div>
                </div>
              }
              signatureNote={<m.span style={{ opacity: signedNote }}>Signed for the seller. This pattern is the signature.</m.span>}
            />
          </Step>
        </ol>
      </Stage>
    </SceneFrame>
  );
}
