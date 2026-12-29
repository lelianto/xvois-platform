import type * as React from "react";
import { cn } from "@/lib/utils";

const FIELD =
  "w-full rounded-control border border-line-strong bg-surface px-4 text-field text-ink transition-colors placeholder:text-muted hover:border-ink focus-visible:border-ink focus-visible:outline-offset-0 disabled:cursor-not-allowed disabled:border-line disabled:bg-canvas disabled:text-muted aria-invalid:border-danger aria-invalid:outline-danger sm:text-body";

export function Input({ className, type = "text", ...props }: React.ComponentProps<"input">) {
  return <input type={type} data-slot="input" className={cn(FIELD, "h-11", className)} {...props} />;
}

export function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return <textarea data-slot="textarea" className={cn(FIELD, "block min-h-11 py-2", className)} {...props} />;
}
