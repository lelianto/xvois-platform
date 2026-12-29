import type * as React from "react";
import { cn } from "@/lib/utils";

export function Label({ className, ...props }: React.ComponentProps<"label">) {
  // biome-ignore lint/a11y/noLabelWithoutControl: callers associate the label through htmlFor.
  return <label data-slot="label" className={cn("block font-medium", className)} {...props} />;
}
