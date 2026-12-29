import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "@/lib/utils";

/** A state in one or two words. For anything that is not a state, use plain text. */
const badgeVariants = cva("inline-flex h-6 w-fit shrink-0 items-center gap-1 rounded-full px-3 text-note font-medium whitespace-nowrap", {
  variants: {
    variant: {
      neutral: "bg-canvas text-muted",
      /** Signed, checked or complete. */
      success: "bg-teal-tint text-teal-ink",
      attention: "bg-copper-tint text-copper",
      danger: "bg-danger-tint text-danger",
    },
  },
  defaultVariants: { variant: "neutral" },
});

export type Tone = NonNullable<VariantProps<typeof badgeVariants>["variant"]>;

export function Badge({ className, variant, ...props }: React.ComponentProps<"span"> & { variant?: Tone }) {
  return <span data-slot="badge" className={cn(badgeVariants({ variant }), className)} {...props} />;
}
