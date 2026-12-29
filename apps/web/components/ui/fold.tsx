import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A part of a page that stays closed until somebody wants it. The line says what is inside, so nothing important is hidden. */
export function Fold(props: { summary: ReactNode; open?: boolean; className?: string; children: ReactNode }) {
  return (
    <details open={props.open} className={cn("group", props.className)}>
      <summary className="flex min-h-11 list-none items-start gap-2 rounded-control py-2 font-medium [&::-webkit-details-marker]:hidden">
        <ChevronRight
          className="mt-0.5 -ml-1 size-5 shrink-0 text-muted transition-transform duration-move ease-out group-open:rotate-90"
          aria-hidden="true"
        />
        <span className="min-w-0 break-words">{props.summary}</span>
      </summary>
      {props.children}
    </details>
  );
}
