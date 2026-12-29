"use client";

import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import type { Loaded } from "@/components/account/use-load";
import { Button } from "@/components/ui/button";

/** Loading and error in the same words everywhere. The content comes only when there is some. */
export function Load<T>({
  of,
  what,
  onRetry,
  children,
}: {
  of: Loaded<T>;
  what: string;
  onRetry: () => void;
  children: (data: T) => ReactNode;
}) {
  if (of.status === "loading") {
    return (
      <p role="status" className="text-muted">
        Loading {what}...
      </p>
    );
  }
  if (of.status === "error") {
    return (
      <div role="alert">
        <p>{of.message}</p>
        <Button variant="secondary" size="sm" className="mt-3" onClick={onRetry}>
          Try again
        </Button>
      </div>
    );
  }
  return children(of.data);
}

/**
 * Says the result of an action and takes the focus, because the button that was pressed is often gone by then.
 * The region is always there, or a screen reader would miss the first message.
 */
export function useSaid() {
  const [text, setText] = useState("");
  const [count, setCount] = useState(0);
  const line = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    if (count > 0) line.current?.focus();
  }, [count]);

  const say = useCallback((next: string) => {
    setText(next);
    setCount((value) => value + 1);
  }, []);

  const said = (
    <p ref={line} role="status" tabIndex={-1} className={text ? "mb-4 font-medium outline-none" : "sr-only"}>
      {text}
    </p>
  );
  return { say, said };
}

const ROW = "rounded-control bg-surface px-4 py-3 shadow-panel";

export function Rows({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul aria-label={label} className="space-y-3">
      {children}
    </ul>
  );
}

export function Row({ title, badge, detail, action }: { title: string; badge?: ReactNode; detail?: ReactNode; action?: ReactNode }) {
  return (
    <li className={`${ROW} flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4`}>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h3 className="break-words">{title}</h3>
          {badge}
        </div>
        {detail ? <div className="mt-1 text-note text-muted">{detail}</div> : null}
      </div>
      {action ? <div className="flex shrink-0 flex-wrap gap-2">{action}</div> : null}
    </li>
  );
}

/** Several answers can be right. For one answer, use `Choices`. */
export function CheckList(props: {
  legend: string;
  options: ReadonlyArray<{ value: string; label: string; detail?: string }>;
  value: readonly string[];
  onChange: (value: string[]) => void;
  error?: string | null;
  errorId?: string;
}) {
  return (
    <fieldset className="min-w-0" aria-describedby={props.error ? props.errorId : undefined}>
      <legend className="font-medium">{props.legend}</legend>
      <div className="mt-2">
        {props.options.map((option) => (
          <label key={option.value} className="flex min-h-11 cursor-pointer items-start gap-3 py-2">
            <input
              type="checkbox"
              checked={props.value.includes(option.value)}
              onChange={(event) =>
                props.onChange(event.target.checked ? [...props.value, option.value] : props.value.filter((item) => item !== option.value))
              }
              className="mt-1 size-4 shrink-0 accent-ink"
            />
            <span className="min-w-0">
              <span className="block break-words">{option.label}</span>
              {option.detail ? <span className="block text-note break-words text-muted">{option.detail}</span> : null}
            </span>
          </label>
        ))}
      </div>
      {props.error ? (
        <p id={props.errorId} role="alert" className="mt-1 text-note font-medium text-danger">
          {props.error}
        </p>
      ) : null}
    </fieldset>
  );
}
