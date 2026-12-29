import { useId } from "react";
import { cn } from "@/lib/utils";

/** One button that turns something on or off at once. A form that is saved later uses a checkbox. */
export function Switch(props: { label: string; help: string; checked: boolean; busy?: boolean; onChange: (checked: boolean) => void }) {
  const { label, help, checked, busy = false } = props;
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <p id={id} className="font-medium">
          {label}
        </p>
        <p id={`${id}-help`} className="mt-1 max-w-measure text-note text-muted">
          {help}
        </p>
      </div>
      {/* The button is larger than what it shows, so a finger can hit it. */}
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={id}
        aria-describedby={`${id}-help`}
        aria-disabled={busy}
        onClick={() => {
          if (!busy) props.onChange(!checked);
        }}
        className="flex h-11 shrink-0 items-center rounded-full"
      >
        <span
          className={cn(
            "flex h-7 w-12 items-center rounded-full p-1 transition-colors duration-quick",
            checked ? "bg-teal-ink" : "bg-line-strong",
            busy && "opacity-60",
          )}
        >
          <span
            className={cn(
              "size-5 rounded-full bg-surface shadow-panel transition-transform duration-quick motion-reduce:transition-none",
              checked && "translate-x-5",
            )}
          />
        </span>
      </button>
    </div>
  );
}
