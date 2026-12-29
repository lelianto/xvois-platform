"use client";

import { useEffect, useRef, useState } from "react";
import { Stage } from "@/components/page-container";
import { ToolPage } from "@/components/tool-page";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";

export interface DemoPurchase {
  seller: string;
  title: string;
  amount: string;
  amountKind: "sample" | "listed";
  billing: string;
  back: string;
}

type Step = "review" | "pending" | "paid" | "declined";

export function DemoCheckout({ purchase }: { purchase: DemoPurchase }) {
  const [step, setStep] = useState<Step>("review");
  const [decline, setDecline] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const retryFocus = useRef(false);

  useEffect(() => {
    if (step !== "review" || retryFocus.current) {
      heading.current?.focus();
      retryFocus.current = false;
    }
    if (step !== "pending") return;
    const timer = window.setTimeout(() => setStep(decline ? "declined" : "paid"), 900);
    return () => window.clearTimeout(timer);
  }, [step, decline]);

  const title = {
    review: "Review your payment",
    pending: "Waiting for the demo provider",
    paid: "Demo payment successful",
    declined: "Demo payment declined",
  }[step];

  return (
    <ToolPage
      trail={[{ label: "Get a signed quote", href: purchase.back }]}
      title="Demo checkout"
      lead="Your agent has prepared the checkout. Review the amount and confirm to try the experience."
    >
      <Stage className="mx-auto mt-8 max-w-bar">
        <section aria-labelledby="demo-payment-title" className="space-y-6 rounded-panel bg-surface p-4 shadow-panel sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 ref={heading} id="demo-payment-title" tabIndex={-1} className="text-heading">
              {title}
            </h2>
            <Badge>Simulation</Badge>
          </div>
          <dl className="space-y-3 border-y py-4">
            <div className="flex justify-between gap-4">
              <dt className="text-muted">Seller</dt>
              <dd className="min-w-0 text-right font-medium break-words">{purchase.seller}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted">Offer</dt>
              <dd className="min-w-0 text-right font-medium break-words">{purchase.title}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-muted">Payment method</dt>
              <dd className="text-right font-medium">Test card</dd>
            </div>
            <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 border-t pt-3">
              <dt className="font-medium">{purchase.amountKind === "listed" ? "Listed price" : "Demo total"}</dt>
              <dd data-testid="demo-amount" className="font-medium tabular-nums">
                {purchase.amount}
                {purchase.billing ? ` ${purchase.billing}` : ""}
              </dd>
            </div>
          </dl>
          {step === "review" ? (
            <>
              {purchase.amountKind === "listed" ? <p className="text-note text-muted">The seller may add taxes or fees.</p> : null}
              <p className="text-note text-muted">This uses a sample payment method. No money is charged and no order is created.</p>
              <div className="flex flex-wrap gap-2">
                <Button onClick={() => setStep("pending")}>Confirm demo payment</Button>
                <a href={purchase.back} className={buttonVariants({ variant: "ghost" })}>
                  Back to quote
                </a>
              </div>
              <details className="text-note text-muted">
                <summary className="min-h-11 cursor-pointer py-3">Test a declined payment</summary>
                <label className="flex min-h-11 cursor-pointer items-center gap-3">
                  <input
                    type="checkbox"
                    className="size-5 accent-ink"
                    checked={decline}
                    onChange={(event) => setDecline(event.target.checked)}
                  />
                  Simulate a decline
                </label>
              </details>
            </>
          ) : step === "pending" ? (
            <div className="space-y-4">
              <p role="status" className="text-muted">
                The demo is waiting for a payment status update.
              </p>
            </div>
          ) : (
            <>
              <Notice tone={step === "paid" ? "success" : "danger"} role="status">
                <p>{step === "paid" ? "Your demo checkout is complete." : "The test provider declined this attempt."}</p>
                <p>No money was charged.</p>
              </Notice>
              <div className="flex flex-wrap gap-2">
                {step === "paid" ? (
                  <a href={purchase.back} className={buttonVariants()}>
                    Back to quote
                  </a>
                ) : (
                  <>
                    <Button
                      onClick={() => {
                        retryFocus.current = true;
                        setDecline(false);
                        setStep("review");
                      }}
                    >
                      Try again
                    </Button>
                    <a href={purchase.back} className={buttonVariants({ variant: "ghost" })}>
                      Back to quote
                    </a>
                  </>
                )}
              </div>
            </>
          )}
        </section>
      </Stage>
    </ToolPage>
  );
}
