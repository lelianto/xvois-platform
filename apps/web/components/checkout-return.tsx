"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Stage } from "@/components/page-container";
import { Button, buttonVariants } from "@/components/ui/button";

const messages = {
  checking: (seller: string) => `Checking the status with ${seller}…`,
  pending: (seller: string) => `${seller} is still waiting for payment confirmation.`,
  paid: (seller: string) => `${seller} confirmed your payment.`,
  closed: (seller: string) => `${seller} closed the checkout.`,
  failed: (seller: string) => `${seller} reported that the payment failed.`,
  expired: (seller: string) => `${seller} reported that the checkout expired.`,
  unavailable: (seller: string) => `This status code is unavailable. Open your billing page at ${seller} to share it again.`,
  error: () => "Could not check the status. Try again shortly.",
};
type State = keyof typeof messages;

/** `seller` is undefined when the link names no seller that shares its status. Its code is then sent nowhere. */
export function CheckoutReturn({ seller }: { seller?: string }) {
  const code = useRef<string | null>(null);
  const [state, setState] = useState<State>("checking");
  const [details, setDetails] = useState<{ offerId?: string; currency?: string }>({});
  const check = useCallback(async () => {
    const token = code.current;
    if (!token || !seller) {
      setState("unavailable");
      return;
    }
    setState("checking");
    try {
      const response = await fetch("/api/checkout/return", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, seller }),
        signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) {
        setState(response.status === 404 ? "unavailable" : "error");
        return;
      }
      const { status, offerId, currency } = await response.json();
      setDetails({ offerId, currency });
      setState(
        status === "paid" || status === "pending" || status === "closed" || status === "failed" || status === "expired" ? status : "error",
      );
    } catch {
      setState("error");
    }
  }, [seller]);

  useEffect(() => {
    const hash = window.location.hash;
    if (hash) {
      code.current = /^#token=([A-Za-z0-9_-]{43})$/.exec(hash)?.[1] ?? null;
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
      void check();
    } else if (!code.current) {
      setState("unavailable");
    }
  }, [check]);

  return (
    <Stage className="mt-6 space-y-4">
      <p role="status" className="font-medium">
        {seller ? messages[state](seller) : "Checkout status is unavailable for this seller."}
      </p>
      {state === "paid" && details.offerId && details.currency ? (
        <p className="text-muted">
          Offer {details.offerId} · {details.currency}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-3">
        {state === "pending" || state === "error" ? (
          <Button variant="secondary" onClick={() => void check()}>
            Check again
          </Button>
        ) : null}
        {seller ? (
          <a href={`/agents/${seller}`} className={buttonVariants()}>
            Continue with the seller agent
          </a>
        ) : null}
      </div>
    </Stage>
  );
}
