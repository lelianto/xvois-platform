"use client";

import { BadgeCheck, Check, ChevronDown, Search } from "lucide-react";
import { AnimatePresence, motionValue, useTransform } from "motion/react";
import * as m from "motion/react-m";
import { type FocusEvent, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { SceneFrame, Timer, useScene, useShare, Working } from "@/components/home/scene";
import { SearchMap, SearchRow, type SearchView, shopState } from "@/components/home/search-map";
import { Stage } from "@/components/page-container";
import { CodeBlock } from "@/components/ui/code-block";
import { spanOf } from "@/lib/scene-beats";
import {
  SEARCH_EXAMPLES,
  SEARCH_STEPS,
  type SearchExample,
  type SearchPhase,
  type SearchStep,
  searchBeats,
  shareOfBudget,
  shopAt,
  winnerOf,
} from "@/lib/search-scene";
import { cn } from "@/lib/utils";

const RUNS = SEARCH_EXAMPLES.map(searchBeats);
const PHASES: readonly SearchPhase[] = ["type", ...SEARCH_STEPS, "done"];
const EASE = [0.22, 1, 0.36, 1] as const;
/** The limit stands at the same place in every search, so the eye finds it again. */
const LIMIT_SHARE = 0.72;
const SIGNATURE_MARKS = [9, 16, 8, 25, 13, 6, 20, 17, 11, 24, 10, 19, 5, 15, 23, 12];

const NOW: Record<SearchPhase, string> = {
  type: "A buyer asks",
  read: "Reading the request",
  find: "Looking around",
  ask: "Asking all three",
  compare: "Comparing",
  quote: "Getting a quote",
  check: "Verifying",
  done: "Found",
};

function titleOf(step: SearchStep, example: SearchExample): string {
  return {
    read: "Read the request",
    find: `Look for ${example.sellers}`,
    ask: `Ask 3 ${example.sellers} at once`,
    compare: example.compare,
    quote: "Get a signed quote",
    check: "Check the signature",
  }[step];
}

/** What happens in a step, in the messages that agents really send where there is one. */
function detailOf(step: SearchStep, example: SearchExample): { text: string; sent?: object } {
  const winner = shopAt(example, winnerOf(example)).name;
  return {
    read: { text: "Vois reads what the buyer needs and uses the budget they set." },
    find: { text: `Only ${example.sellers} that publish an agent can answer. The others are passed by.` },
    ask: { text: "Each agent gets the same message.", sent: { action: "search_offers", query: example.query } },
    compare: {
      text: "Compare listed prices in the same currency and check availability where the seller provides it.",
      sent: { action: "check_availability", offerId: "<offer-id>" },
    },
    quote: {
      text: `Request a quote from the selected seller, here shown as ${winner}.`,
      sent: { action: "request_quote", offerId: "<offer-id>" },
    },
    check: { text: "When a seller returns a signed quote, Vois checks its signature against the seller’s public key." },
  }[step];
}

function Step(props: {
  view: SearchView;
  step: SearchStep;
  open: boolean;
  past: boolean;
  onOpen: () => void;
  note?: ReactNode;
  children?: ReactNode;
}) {
  const { view, step, open } = props;
  const { example, beats, beat, time, reached } = view;
  const here = reached(step);
  const active = beat.phase === step;
  const { start, end } = spanOf(beats, step);
  const detail = detailOf(step, example);
  const id = props.past ? undefined : `search-${step}`;
  return (
    <li
      data-reached={here}
      className={cn(
        "transition-[opacity,translate] duration-enter ease-out",
        here ? "translate-y-0 opacity-100" : "invisible translate-y-3 opacity-0",
      )}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={props.onOpen}
        className="group -mx-2 flex h-11 w-[calc(100%+1rem)] items-center gap-4 rounded-control px-2 text-left transition-colors hover:bg-canvas sm:h-9"
      >
        {active ? <Working time={time} /> : <Check aria-hidden="true" className="size-4 shrink-0 text-teal" />}
        <span className={cn("min-w-0 flex-1 truncate transition-colors", active ? "font-medium text-ink" : "text-ink")}>
          {titleOf(step, example)}
        </span>
        <span aria-hidden="true" className={cn("flex items-center gap-3 text-note text-muted", !props.note && "max-sm:hidden")}>
          {props.note}
          <Timer time={time} start={start} end={end} className="w-8 text-right max-sm:hidden" />
        </span>
        <ChevronDown
          aria-hidden="true"
          className={cn("size-4 shrink-0 text-line-strong transition-transform duration-move group-hover:text-ink", open && "rotate-180")}
        />
      </button>
      {props.children ? <div className={cn("pb-2 pl-8", step === "ask" && "max-sm:pl-0")}>{props.children}</div> : null}
      <div id={id} hidden={!open} className="pt-2 pb-3 pl-8">
        <p className="mb-2 text-note text-muted">{detail.text}</p>
        {detail.sent ? <CodeBlock full>{JSON.stringify(detail.sent)}</CodeBlock> : null}
      </div>
    </li>
  );
}

/** One shop in the log: a bar as long as its price, against the same limit as the others. */
function ShopLine({ view, index, flight }: { view: SearchView; index: number; flight?: string }) {
  const { example, beats, time, reached } = view;
  const shop = shopAt(example, index);
  const state = shopState(view, index);
  const waiting = state === "idle" || state === "asked";
  const { start } = spanOf(beats, "ask");
  const share = (shop.price / example.limit) * LIMIT_SHARE;
  const over = Math.max(share - LIMIT_SHARE, 0);
  const x = useTransform(time, (now) => `${150 - 150 * Math.cos(((now - start) / 700) * Math.PI)}%`);
  const shown = useShare(time, start + shop.takes, start + shop.takes + 400);
  const grown = useTransform(shown, (value) => `${-100 * (1 - value) ** 3}%`);
  const word = { idle: "", asked: "", fits: "Fits", over: "Over budget", full: shop.full, won: "Best fit" }[state];
  const out = state === "over" || state === "full";
  const flies = flight !== undefined && state === "won" && !reached("done");
  return (
    <li
      className={cn(
        "-mx-2 grid h-8 grid-cols-[7.5rem_minmax(0,1fr)_2.5rem_1rem] items-center gap-2 rounded-control px-2 transition-colors duration-move sm:grid-cols-[8.5rem_minmax(0,1fr)_2.5rem_6.5rem] sm:gap-3",
        state === "won" && "bg-teal-tint",
      )}
    >
      <span className={cn("truncate text-note transition-colors", out ? "text-muted" : "text-ink")}>{shop.name}</span>
      <span aria-hidden="true" className="relative flex h-8 items-center">
        <span className="relative h-1.5 w-full overflow-hidden rounded-full bg-line">
          {waiting ? (
            <m.span style={{ x }} className="absolute inset-y-0 left-0 w-1/4 rounded-full bg-line-strong" />
          ) : (
            <m.span style={{ x: grown }} className="absolute inset-y-0 left-0 flex w-full">
              <span
                style={{ width: `${(share - over) * 100}%` }}
                className={cn("h-full transition-colors", state === "won" ? "bg-teal" : out ? "bg-line-strong" : "bg-ink")}
              />
              <span style={{ width: `${over * 100}%` }} className="h-full bg-copper" />
            </m.span>
          )}
        </span>
        <span style={{ left: `${LIMIT_SHARE * 100}%` }} className="absolute inset-y-0 w-px bg-ink" />
      </span>
      <span className="relative text-right tabular-nums">
        {waiting ? (
          <Timer time={time} start={start} end={start + shop.takes} className="text-note text-muted" />
        ) : (
          <span
            className={cn(
              "inline-block font-medium",
              state === "over" ? "text-copper line-through" : out && "text-muted line-through",
              flies && "opacity-0",
            )}
          >
            {shareOfBudget(example, shop)}
          </span>
        )}
        {/* The same price once more, on top. When the search ends, this one flies to the result. */}
        {flies ? (
          <m.span layoutId={flight} aria-hidden="true" className="absolute top-0 right-0 font-medium">
            {shareOfBudget(example, shop)}
          </m.span>
        ) : null}
      </span>
      <span className={cn("flex items-center gap-1 text-note", out ? "text-copper" : "text-teal-ink")}>
        {waiting || out ? null : <Check aria-hidden="true" className="size-4 shrink-0" />}
        {out ? (
          <span aria-hidden="true" className="size-4 text-center font-medium sm:hidden">
            ×
          </span>
        ) : null}
        <span className="max-sm:sr-only">{word}</span>
      </span>
    </li>
  );
}

function Segment({ view, step }: { view: SearchView; step: SearchStep }) {
  const { start, end } = spanOf(view.beats, step);
  return (
    <span className="h-1 overflow-hidden rounded-full bg-line">
      <m.span style={{ scaleX: useShare(view.time, start, end) }} className="block h-full origin-left bg-teal" />
    </span>
  );
}

/** First what happens now, then the signed price in the same place. */
function Result({ view, flight }: { view: SearchView; flight: string }) {
  const { example, beats, beat, time, reached } = view;
  const winner = shopAt(example, winnerOf(example));
  const done = reached("done");
  return (
    <div className={cn("grid h-40 rounded-control p-4 transition-colors duration-enter", done ? "bg-teal-tint" : "bg-canvas")}>
      <AnimatePresence initial={false}>
        {done ? (
          <m.div
            key="price"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.12 } }}
            transition={{ duration: 0.3, delay: 0.1 }}
            className="col-start-1 row-start-1 flex min-w-0 flex-col justify-between"
          >
            <div className="flex items-start justify-between gap-2">
              <m.p layoutId={flight} transition={{ duration: 0.7, ease: EASE }} className="display w-fit text-title">
                {shareOfBudget(example, winner)}
              </m.p>
              <div className="flex min-w-0 flex-col items-end gap-1 text-right">
                <span className="flex items-center gap-1 font-medium text-teal-ink">
                  <BadgeCheck aria-hidden="true" className="size-4 shrink-0" />
                  Quote check
                </span>
                <span className="text-note text-muted">Budget comparison</span>
              </div>
            </div>
            {/* A line of its own, so a long name never runs into the signature. */}
            <p className="truncate">
              <span className="max-sm:hidden">{example.offer} from </span>
              <span className="sm:hidden">From </span>
              {winner.name}
            </p>
            <span aria-hidden="true" className="flex h-8 items-center justify-between gap-0.5 text-teal">
              {[0, 1, 2, 3].flatMap((row) =>
                SIGNATURE_MARKS.map((_, column) => (
                  <span
                    // biome-ignore lint/suspicious/noArrayIndexKey: fixed positions in a decorative pattern
                    key={`${row}-${column}`}
                    style={{ height: SIGNATURE_MARKS[(column * (row + 1) + row) % SIGNATURE_MARKS.length] }}
                    className="w-0.5 rounded-full bg-current"
                  />
                )),
              )}
            </span>
          </m.div>
        ) : (
          <m.div
            key="work"
            aria-hidden="true"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.12 } }}
            transition={{ duration: 0.25, delay: 0.12 }}
            className="col-start-1 row-start-1 flex min-w-0 flex-col justify-center gap-4 sm:gap-6"
          >
            <div className="flex items-center gap-3">
              <Working time={time} className="size-6" />
              <p className="min-w-0 flex-1 truncate text-lead font-medium sm:text-heading">{NOW[beat.phase]}</p>
              <Timer time={time} start={spanOf(beats, "read").start} end={spanOf(beats, "check").end} className="text-muted" />
            </div>
            <div className="grid grid-cols-6 gap-1">
              {SEARCH_STEPS.map((step) => (
                <Segment key={step} view={view} step={step} />
              ))}
            </div>
            <SearchRow view={view} className="lg:hidden" />
          </m.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function Request({ view }: { view: SearchView }) {
  const { request } = view.example;
  const { end } = spanOf(view.beats, "type");
  const typed = useTransform(view.time, (now) => request.slice(0, Math.ceil((now / (end - 300)) * request.length)));
  return (
    <p className="flex h-12 items-center gap-3 rounded-control bg-canvas px-4 font-medium">
      <Search aria-hidden="true" className="size-4 shrink-0 text-muted" />
      <span className="min-w-0 truncate">
        {view.reached("read") ? request : <m.span>{typed}</m.span>}
        {view.reached("read") ? null : <span aria-hidden="true" className="ml-0.5 inline-block h-4 w-0.5 translate-y-0.5 bg-ink" />}
      </span>
    </p>
  );
}

function Log({
  view,
  flight,
  open,
  onOpen,
}: {
  view: SearchView;
  flight?: string;
  open?: SearchStep;
  onOpen?: (step: SearchStep) => void;
}) {
  const { example, reached } = view;
  const step = (name: SearchStep) => ({ view, step: name, past: !flight, open: open === name, onOpen: () => onOpen?.(name) });
  const chip = "rounded-full bg-stage px-3 py-0.5 text-note";
  return (
    <>
      <Request view={view} />
      <ol className="mt-3">
        <Step {...step("read")}>
          <p className="flex gap-2">
            <span className={chip}>{example.query}</span>
            <span className={chip}>Budget limit</span>
          </p>
        </Step>
        <Step {...step("find")} note={reached("ask") ? <span className="text-ink">3 found</span> : null} />
        <Step {...step("ask")}>
          <ul>
            {example.shops.map((shop, index) => (
              <ShopLine key={shop.name} view={view} index={index} flight={flight} />
            ))}
          </ul>
        </Step>
        <Step {...step("compare")}>
          <p className="text-note text-muted">{example.chosen}</p>
        </Step>
        <Step {...step("quote")} />
        <Step {...step("check")} />
      </ol>
    </>
  );
}

/** A run as it is when it has ended. */
function endOf(run: number): SearchView {
  const example = SEARCH_EXAMPLES[run] ?? (SEARCH_EXAMPLES[0] as SearchExample);
  const beats = RUNS[run] ?? [];
  const end = beats.reduce((sum, { ms }) => sum + ms, 0);
  return { example, beats, beat: { phase: "done", ms: 0, answered: [0, 1, 2] }, run, time: motionValue(end), reached: () => true };
}

const PAST = SEARCH_EXAMPLES.map((_, run) => endOf(run));
const GAP = 24;

/**
 * The log runs like a real one: new lines come in at the bottom and push the older ones up, so the search before this one
 * leaves at the top while the next one starts. Its height never changes, because the lines to come already take their place.
 */
function Flow(props: {
  view: SearchView;
  round: number;
  before: number;
  /** Without motion a new search is simply there: nothing would bring it in from its first place. */
  moves: boolean;
  children: ReactNode;
}) {
  const { view, round, before, moves, children } = props;
  const log = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ height: 0, ahead: 0 });
  const { phase } = view.beat;
  const past = PAST[before];
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new phase shows more lines, so it measures again.
  useLayoutEffect(() => {
    const element = log.current;
    if (!element) return;
    const measure = () => {
      const lines = [...element.querySelectorAll<HTMLElement>("li[data-reached=true]")];
      const last = lines.at(-1) ?? element.querySelector("p");
      const height = element.offsetHeight;
      const ahead = phase === "done" || !last ? 0 : height - last.offsetTop - last.offsetHeight;
      setSize((old) => (old.height === height && old.ahead === ahead ? old : { height, ahead }));
    };
    measure();
    if (!("ResizeObserver" in window)) return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [phase, round]);
  return (
    <div className={cn("-mx-3 overflow-clip px-3", phase !== "done" && "mask-t-from-90%")}>
      <m.div
        key={round}
        initial={round === 0 || !moves ? false : { y: size.height + GAP }}
        animate={{ y: size.ahead }}
        transition={{ duration: 0.55, ease: EASE }}
        className="relative"
      >
        {round === 0 || !past || !moves ? null : (
          <div inert aria-hidden="true" style={{ marginBottom: GAP }} className="absolute inset-x-0 bottom-full opacity-40">
            <Log view={past} />
          </div>
        )}
        <div ref={log} className="relative">
          {children}
        </div>
      </m.div>
    </div>
  );
}

/** A search with a budget: the log on the left, the agents it talks to on the right, and one clock for both. */
export function SearchScene() {
  const scene = useScene(RUNS);
  const [open, setOpen] = useState<SearchStep>();
  const [reading, setReading] = useState(false);
  const example = SEARCH_EXAMPLES[scene.run] ?? (SEARCH_EXAMPLES[0] as SearchExample);
  const beats = RUNS[scene.run] ?? [];
  const beat = beats[scene.beat] ?? { phase: "done", ms: 0, answered: [0, 1, 2] };
  const now = PHASES.indexOf(beat.phase);
  const view: SearchView = { example, beats, beat, run: scene.run, time: scene.time, reached: (phase) => PHASES.indexOf(phase) <= now };
  const flight = `search-price-${scene.round}`;

  // The scene waits while someone reads a step or walks through the steps with the keyboard, so nothing disappears under them.
  const show = (step?: SearchStep, focused = reading) => {
    setOpen(step);
    setReading(focused);
    scene.hold(step !== undefined || focused);
  };
  const onFocus = (event: FocusEvent) => show(open, event.target.matches(":focus-visible"));
  const onBlur = (event: FocusEvent) => {
    if (!event.currentTarget.contains(event.relatedTarget)) show(open, false);
  };

  return (
    <SceneFrame
      scene={scene}
      className="mt-12"
      visual="budget-search"
      summary="An illustration of budget search. The map shows seller replies and the bars show each offer as a share of the budget. The result shows where Vois checks a signed quote."
    >
      <Stage>
        <fieldset className="flex gap-1">
          <legend className="sr-only">Budget search scenarios</legend>
          {SEARCH_EXAMPLES.map(({ id, label }, run) => (
            <button
              key={id}
              type="button"
              aria-pressed={run === scene.run}
              onClick={() => {
                show(undefined, false);
                scene.choose(run);
              }}
              className={cn(
                "h-11 rounded-full px-3 text-note font-medium transition-colors sm:h-9 sm:px-4",
                run === scene.run ? "bg-surface text-ink shadow-panel" : "text-muted hover:text-ink",
              )}
            >
              {label}
            </button>
          ))}
        </fieldset>
        <div className="mt-4 grid items-center gap-12 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
          <div data-home-card className="min-w-0 rounded-panel bg-surface p-4 shadow-panel sm:p-6">
            {/* biome-ignore lint/a11y/noStaticElementInteractions: it only notices that the keyboard is inside. */}
            <div onFocus={onFocus} onBlur={onBlur}>
              <Flow moves={scene.moves} view={view} round={scene.round} before={(scene.run + RUNS.length - 1) % RUNS.length}>
                <Log view={view} flight={flight} open={open} onOpen={(step) => show(open === step ? undefined : step)} />
              </Flow>
            </div>
            <div className="mt-3">
              <Result view={view} flight={flight} />
            </div>
          </div>
          <div className="grid max-lg:hidden">
            <AnimatePresence initial={false}>
              <m.div
                key={scene.round}
                initial={scene.moves ? { opacity: 0 } : false}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.45 }}
                className="col-start-1 row-start-1 min-w-0"
              >
                <SearchMap view={view} />
              </m.div>
            </AnimatePresence>
          </div>
        </div>
      </Stage>
    </SceneFrame>
  );
}
