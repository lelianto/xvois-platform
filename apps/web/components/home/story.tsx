import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** One step on the line. The marker fills when the step is done, and the line grows to the next one. */
export function StoryStep({ number, done, children }: { number: number; done: number; children: ReactNode }) {
  return (
    <li data-home-card className="group relative flex gap-4 pb-8 last:pb-0">
      <span aria-hidden="true" className="absolute top-8 bottom-0 left-4 w-px bg-line group-last:hidden">
        <span
          className={cn(
            "block h-full origin-top bg-ink transition-transform duration-enter ease-out",
            done > number ? "scale-y-100" : "scale-y-0",
          )}
        />
      </span>
      <span
        aria-hidden="true"
        className={cn(
          "relative flex size-8 shrink-0 items-center justify-center rounded-full border text-note font-medium tabular-nums transition-colors duration-move ease-out",
          done >= number ? "border-ink bg-ink text-surface" : "border-line-strong bg-surface text-muted",
        )}
      >
        {number}
      </span>
      <div className="min-w-0 flex-1 pt-1">{children}</div>
    </li>
  );
}
