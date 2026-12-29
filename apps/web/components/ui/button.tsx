import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full font-medium transition-colors disabled:pointer-events-none",
  {
    variants: {
      variant: {
        /** The main action. One per task. */
        default: "bg-ink text-surface hover:bg-teal-ink disabled:bg-line disabled:text-muted",
        secondary: "bg-surface text-ink shadow-panel hover:bg-canvas disabled:bg-canvas disabled:text-muted disabled:shadow-none",
        ghost: "text-muted hover:bg-canvas hover:text-ink",
      },
      size: {
        default: "h-11 px-6 text-body",
        /** Smaller from tablet width up. On a phone every button stays 44px high. */
        sm: "h-11 px-4 text-note sm:h-9",
        icon: "size-11 shrink-0 sm:size-9",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

export interface ButtonProps extends React.ComponentProps<"button">, VariantProps<typeof buttonVariants> {}

export function Button({ className, variant, size, type = "button", ...props }: ButtonProps) {
  return <button type={type} data-slot="button" className={cn(buttonVariants({ variant, size }), className)} {...props} />;
}

export { buttonVariants };

/** A link inside text. */
export const TEXT_LINK = "text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink";

/** A quiet link on a line of its own. It is as high as a button, so a finger can hit it. */
export const LINE_LINK = `inline-flex min-h-11 items-center font-medium ${TEXT_LINK}`;
