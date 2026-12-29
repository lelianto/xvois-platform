"use client";

import { BadgeCheck, FileCheck2 } from "lucide-react";
import { useTransform } from "motion/react";
import * as m from "motion/react-m";
import { SceneFrame, useScene, useTrack } from "@/components/home/scene";
import { Stage } from "@/components/page-container";
import { SignatureStrip } from "@/components/signature-strip";
import { EXAMPLE_SIGNATURE } from "@/lib/example-signature";
import { SEAL, SEAL_BEATS } from "@/lib/seal-scene";

const RUNS = [SEAL_BEATS];

/** A light goes over the signature of a quote and turns it teal, bar by bar. */
export function SealScene() {
  const scene = useScene(RUNS);
  const { time } = scene;
  const way = useTrack(time, SEAL.way);
  const mark = useTrack(time, SEAL.mark);
  return (
    <SceneFrame
      scene={scene}
      className="mt-12"
      summary="An example. The signature of a quote is checked again and again, and it always fits."
    >
      <Stage>
        <div aria-hidden="true" className="flex items-center gap-4 sm:gap-8">
          <FileCheck2 className="size-8 shrink-0 max-sm:hidden" strokeWidth={1.5} />
          <div className="relative min-w-0 flex-1 overflow-clip py-2">
            <SignatureStrip signature={EXAMPLE_SIGNATURE} tone="neutral" />
            <m.div
              style={{
                clipPath: useTransform(way, (value) => `inset(0 ${((1 - value) * 100).toFixed(2)}% 0 0)`),
                opacity: useTrack(time, SEAL.checked),
              }}
              className="absolute inset-x-0 top-2 text-teal"
            >
              <SignatureStrip signature={EXAMPLE_SIGNATURE} tone="success" />
            </m.div>
            <m.div
              style={{ x: useTransform(way, (value) => `${(value * 100).toFixed(2)}%`), opacity: useTrack(time, SEAL.light) }}
              className="absolute inset-0"
            >
              <span className="block h-full w-1 rounded-full bg-ink" />
            </m.div>
          </div>
          <m.span style={{ scale: mark, opacity: mark }} className="flex shrink-0 items-center gap-2 font-medium text-teal-ink">
            <BadgeCheck className="size-8" strokeWidth={1.5} />
            <span className="max-sm:hidden">Nothing changed</span>
          </m.span>
        </div>
      </Stage>
    </SceneFrame>
  );
}
