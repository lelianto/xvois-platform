"use client";

import { type FeatureBundle, LazyMotion, type MotionValue, motionValue, useTransform } from "motion/react";
import * as m from "motion/react-m";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { along, type Track } from "@/lib/scene-beats";
import { cn } from "@/lib/utils";

const WAITING = {} as FeatureBundle;
/** A tab that slept must not jump ahead. */
const LONGEST_FRAME = 100;

export interface Scene {
  area: React.RefObject<HTMLDivElement | null>;
  features: FeatureBundle;
  /** Which run is on the screen, and which of its beats. */
  run: number;
  beat: number;
  /** Counts every start, so two runs after each other never share an element. */
  round: number;
  /** Milliseconds since the start of the run. Everything that moves reads this one clock, so stopping it stops everything. */
  time: MotionValue<number>;
  moves: boolean;
  /** Shows one run: from the start, or finished without motion. */
  choose: (run: number) => void;
  /** Stops the clock while the visitor reads something in the scene. */
  hold: (on: boolean) => void;
}

const total = (beats: readonly { ms: number }[]) => beats.reduce((sum, beat) => sum + beat.ms, 0);

/**
 * Plays runs one after another, for as long as the scene is in view. A run is a list of beats, each with its duration.
 * The server sends the first run finished. It stays that way without scripts and for people who ask for less motion.
 */
export function useScene(runs: ReadonlyArray<ReadonlyArray<{ ms: number }>>): Scene {
  const area = useRef<HTMLDivElement>(null);
  const lengths = useMemo(() => runs.map(total), [runs]);
  const last = useCallback((run: number) => (runs[run]?.length ?? 1) - 1, [runs]);
  // Every round gets a clock of its own, so a run that is leaving keeps the times it ended with.
  const [at, setAt] = useState(() => ({ run: 0, beat: last(0), round: 0, time: motionValue(lengths[0] ?? 0) }));
  const place = useRef(at);
  const visible = useRef(false);
  const [inView, setInView] = useState(false);
  const [near, setNear] = useState(false);
  const [features, setFeatures] = useState<FeatureBundle>(WAITING);
  const [still, setStill] = useState(true);
  const [held, hold] = useState(false);

  const go = useCallback((next: typeof at) => {
    place.current = next;
    setAt(next);
  }, []);
  const show = useCallback(
    (run: number, finished: boolean) => {
      const time = motionValue(finished ? (lengths[run] ?? 0) : 0);
      go({ run, beat: finished ? last(run) : 0, round: place.current.round + 1, time });
    },
    [go, last, lengths],
  );

  useEffect(() => {
    const query = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!area.current || !query || !("IntersectionObserver" in window)) return;
    const choose = () => {
      setStill(query.matches);
      if (query.matches) show(place.current.run, true);
    };
    setStill(query.matches);
    query.addEventListener("change", choose);
    const close = new IntersectionObserver((entries) => entries.at(-1)?.isIntersecting && setNear(true), { rootMargin: "100% 0px" });
    // It counts as in view when it reaches the middle of the screen, also when it is taller than the screen.
    const seen = new IntersectionObserver(
      (entries) => {
        visible.current = entries.at(-1)?.isIntersecting ?? false;
        setInView(visible.current);
      },
      { rootMargin: "-25% 0px" },
    );
    close.observe(area.current);
    seen.observe(area.current);
    return () => {
      query.removeEventListener("change", choose);
      close.disconnect();
      seen.disconnect();
    };
  }, [show]);

  useEffect(() => {
    if (!near || still || features !== WAITING) return;
    let stopped = false;
    import("./motion-features").then(
      (loaded) => {
        if (stopped) return;
        // Someone who already looks at the finished run sees it move on to the next one, not jump back.
        if (!visible.current) show(0, false);
        setFeatures(loaded.default as FeatureBundle);
      },
      // Without the library the finished run stays, which says the same.
      () => undefined,
    );
    return () => {
      stopped = true;
    };
  }, [near, still, features, show]);

  const moves = features !== WAITING && !still;
  const playing = moves && inView && !held;
  useEffect(() => {
    if (!playing) return;
    let before: number | undefined;
    let request = requestAnimationFrame(function tick(now) {
      const { run, beat, time } = place.current;
      const next = time.get() + Math.min(now - (before ?? now), LONGEST_FRAME);
      before = now;
      if (next >= (lengths[run] ?? 0)) show((run + 1) % runs.length, false);
      else {
        time.set(next);
        let clock = 0;
        const current = runs[run]?.findIndex(({ ms }) => {
          clock += ms;
          return next < clock;
        });
        if (current !== undefined && current !== beat) go({ ...place.current, beat: current });
      }
      request = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(request);
  }, [playing, runs, lengths, go, show]);

  return {
    area,
    features,
    ...at,
    moves,
    choose: (run) => show(run, !moves),
    hold,
  };
}

/** Holds a scene. What moves inside is a picture for the eye, and `summary` says the same once to a screen reader. */
export function SceneFrame({
  scene,
  summary,
  className,
  children,
}: {
  scene: Scene;
  summary: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <LazyMotion features={scene.features} strict>
      <div ref={scene.area} data-example data-moves={scene.moves || undefined} className={className}>
        <p className="sr-only">{summary}</p>
        {children}
      </div>
    </LazyMotion>
  );
}

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);
export const seconds = (ms: number) => `${(ms / 1_000).toFixed(1)} s`;

/** Counts from `start` to `end` on the clock of the scene, then stays. */
export function Timer({ time, start, end, className }: { time: MotionValue<number>; start: number; end: number; className?: string }) {
  const text = useTransform(time, (now) => seconds(clamp(now, start, end) - start));
  return <m.span className={cn("tabular-nums", className)}>{text}</m.span>;
}

/** The share of a span that has passed, from 0 to 1. */
export function useShare(time: MotionValue<number>, start: number, end: number): MotionValue<number> {
  return useTransform(time, (now) => clamp((now - start) / (end - start), 0, 1));
}

/** A value that follows its track on the clock of the scene. */
export function useTrack(time: MotionValue<number>, track: Track): MotionValue<number> {
  return useTransform(time, (now) => along(track, now));
}

/** Three bars that rise and fall like the signature, so work in progress already looks like its result. */
export function Working({ time, className }: { time: MotionValue<number>; className?: string }) {
  return (
    <span aria-hidden="true" className={cn("flex size-4 items-center justify-center gap-0.5 text-teal", className)}>
      {[0, 1, 2].map((bar) => (
        <Bar key={bar} time={time} shift={bar * 160} />
      ))}
    </span>
  );
}

function Bar({ time, shift }: { time: MotionValue<number>; shift: number }) {
  const scaleY = useTransform(time, (now) => 0.35 + 0.65 * Math.abs(Math.sin(((now - shift) / 900) * Math.PI)));
  return <m.span style={{ scaleY }} className="h-full w-0.5 rounded-full bg-current" />;
}
