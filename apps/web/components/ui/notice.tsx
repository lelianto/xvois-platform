import type * as React from "react";
import { cn } from "@/lib/utils";

const TONES = {
  neutral: "bg-canvas text-ink",
  success: "bg-teal-tint text-teal-ink",
  attention: "bg-copper-tint text-copper",
  danger: "bg-danger-tint text-danger",
};

/** A message about the task on this part of the page. */
export function Notice({ tone, className, ...props }: React.ComponentProps<"div"> & { tone: keyof typeof TONES }) {
  return <div className={cn("rounded-control px-4 py-3 break-words", TONES[tone], className)} {...props} />;
}
