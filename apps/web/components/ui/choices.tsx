import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A choice between a few short options, always visible. */
export function Choices<T extends string>(props: {
  legend: ReactNode;
  name: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="min-w-0" disabled={props.disabled}>
      <legend className="font-medium">{props.legend}</legend>
      <div className="mt-2 flex flex-wrap gap-2">
        {props.options.map((option) => (
          <label
            key={option.value}
            className={cn(
              "flex h-11 cursor-pointer items-center rounded-full border bg-surface px-4 transition-colors has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ink",
              option.value === props.value
                ? "border-ink font-medium inset-ring inset-ring-ink"
                : "border-line text-muted hover:border-line-strong",
            )}
          >
            <input
              type="radio"
              name={props.name}
              value={option.value}
              checked={option.value === props.value}
              onChange={() => props.onChange(option.value)}
              className="sr-only"
            />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
