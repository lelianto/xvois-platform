"use client";

import { type ReactNode, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

/** A value that must be copied exactly. It is shown in full, so it can also be selected by hand. */
export function CopyField(props: {
  label: string;
  value: string;
  help?: ReactNode;
  /** `default` when copying it is the main action of the page. */
  variant?: "default" | "secondary";
}) {
  const { label, value, help, variant = "secondary" } = props;
  const [result, setResult] = useState<"copied" | "failed" | null>(null);
  const text = useRef<HTMLElement>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setResult("copied");
    } catch {
      if (text.current) window.getSelection()?.selectAllChildren(text.current);
      setResult("failed");
    }
  }

  const action = result === "copied" ? "Copied" : "Copy";
  return (
    <div>
      <p className="font-medium">{label}</p>
      <div className="mt-1 flex flex-col gap-2 sm:flex-row sm:items-start">
        <code ref={text} className="min-w-0 flex-1 rounded-control bg-canvas px-4 py-3 font-mono text-note break-all">
          {value}
        </code>
        {/* The name starts with the words on the button, for people who control the page by voice. */}
        <Button variant={variant} aria-label={`${action}: ${label}`} onClick={() => void copy()}>
          {action}
        </Button>
      </div>
      <p role="status" className={result === "failed" ? "mt-1 text-note text-muted" : "sr-only"}>
        {result === "copied"
          ? `${label} copied`
          : result === "failed"
            ? "Your browser did not allow it. The text is selected, copy it yourself."
            : ""}
      </p>
      {help ? <p className="mt-1 text-note text-muted">{help}</p> : null}
    </div>
  );
}
