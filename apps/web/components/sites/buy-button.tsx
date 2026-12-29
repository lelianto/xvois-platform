"use client";

import { buttonVariants } from "@/components/ui/button";
import { type BuyAction, buyAction } from "@/lib/buy-link";
import { countClick } from "@/lib/sites-client";
import { cn } from "@/lib/utils";

/** Leads to the seller's own place to buy. The whole name of that place is always visible, however long it is. */
export function BuyButton(props: { domain: string; to: string | undefined; offer?: string; variant?: "default" | "secondary" }) {
  const { domain, to, offer, variant } = props;
  const action: BuyAction | undefined = buyAction(to);
  if (!action) return null;
  return (
    <a
      href={action.href}
      {...(action.newTab ? { target: "_blank" } : {})}
      rel="noopener noreferrer nofollow ugc"
      onClick={() => countClick(domain)}
      // The middle button of a mouse opens it in a tab behind this one.
      onAuxClick={(event) => event.button === 1 && countClick(domain)}
      data-testid="buy"
      className={cn(buttonVariants({ variant }), "h-auto min-h-11 min-w-0 py-2 text-center break-all whitespace-normal")}
    >
      <span>
        {action.label}
        <span className="sr-only">
          {offer ? ` for ${offer}` : ""}
          {action.newTab ? " (opens a new tab)" : ""}
        </span>
      </span>
    </a>
  );
}
