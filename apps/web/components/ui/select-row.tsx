import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** One row of a list where one item is open at a time. */
export function SelectRow(props: {
  selected: boolean;
  onSelect: () => void;
  title: string;
  /** Short value on the right, such as a price or a state. */
  value?: ReactNode;
  detail?: ReactNode;
  testId?: string;
}) {
  return (
    <button
      type="button"
      data-testid={props.testId}
      aria-pressed={props.selected}
      onClick={props.onSelect}
      className={cn(
        "block w-full rounded-control bg-surface px-4 py-3 text-left shadow-panel transition-colors",
        props.selected ? "inset-ring-2 inset-ring-ink" : "hover:bg-canvas",
      )}
    >
      <span className="flex flex-wrap items-baseline justify-between gap-x-4">
        <span className="font-medium">{props.title}</span>
        <span className="font-medium">{props.value}</span>
      </span>
      {props.detail ? <span className="mt-1 block text-note text-muted">{props.detail}</span> : null}
    </button>
  );
}
