"use client";

import type { Quote } from "@xvois/trust";
import { ArrowUpRight } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useSession } from "@/components/account/session";
import { Button, buttonVariants } from "@/components/ui/button";
import { formatMoney } from "@/lib/quote-check";
import type { SellerCheckout } from "@/lib/ucp-checkout";
import { cn } from "@/lib/utils";
import styles from "./signed-prices.module.css";

const steps = ["Quote", "Seller checkout", "Order status"];

type CheckoutStatus = SellerCheckout & { statusToken: string };
export type CheckoutAttempt = { seller: string; domain: string; offerId: string; requestId: string } & (
  | { quote: Quote; checkout?: undefined }
  | { checkout: CheckoutStatus; quote?: undefined }
);

export function rememberedCheckouts(): CheckoutAttempt[] {
  const attempts = window.history.state?.voisCheckouts;
  return Array.isArray(attempts) ? attempts : [];
}

function rememberCheckout(requestId: string, attempt?: CheckoutAttempt) {
  const existing = rememberedCheckouts().filter((entry) => entry.requestId !== requestId);
  window.history.replaceState({ ...window.history.state, voisCheckouts: attempt ? [...existing, attempt] : existing }, "");
}

type Props =
  | { seller: string; domain: string; offerId: string; quote: Quote; intent?: string; onStart?: () => void }
  | { resume: CheckoutAttempt; onChange: (requestId: string, attempt?: CheckoutAttempt) => void };

export function VoisCheckout(props: Props) {
  const resumed = "resume" in props;
  const { seller, domain } = "resume" in props ? props.resume : props;
  const [attempt, setAttempt] = useState("resume" in props ? props.resume : undefined);
  const checkout = attempt?.checkout;
  const busy = useRef(false);
  const openedSeller = useRef(false);
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState("");
  const [mayDismiss, setMayDismiss] = useState(false);
  const session = useSession();
  const intent = "intent" in props ? props.intent : undefined;

  useEffect(() => {
    if (intent) setAttempt(rememberedCheckouts().find(({ requestId }) => requestId === intent));
  }, [intent]);

  async function check() {
    if (busy.current) return;
    busy.current = true;
    setLoading(true);
    setProblem("");
    try {
      let current = attempt;
      if (!current) {
        if ("resume" in props) return;
        current = { seller, domain, offerId: props.offerId, quote: props.quote, requestId: intent ?? crypto.randomUUID() };
        rememberCheckout(current.requestId, current);
        setAttempt(current);
        props.onStart?.();
      }
      const { requestId } = current;
      const response = await fetch("/api/vois/ucp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          checkout
            ? {
                action: "status",
                seller: domain,
                requestId: crypto.randomUUID(),
                id: checkout.id,
                amount: checkout.amount,
                currency: checkout.currency,
                statusToken: checkout.statusToken,
              }
            : { action: "create", seller: domain, requestId, quote: current.quote, authorize: true, intent },
        ),
        signal: AbortSignal.timeout(15_000),
      });
      const body = await response.json();
      if (!response.ok) {
        setProblem(typeof body.error === "string" ? body.error : "The seller checkout is unavailable.");
        setMayDismiss(!checkout && (response.status === 404 || response.status === 409));
        return;
      }
      const updated: CheckoutAttempt = { seller, domain, offerId: current.offerId, requestId, checkout: body };
      rememberCheckout(requestId, updated);
      setAttempt(updated);
      if ("resume" in props) props.onChange(requestId, updated);
    } catch {
      setProblem("Could not reach the seller checkout. Try again.");
    } finally {
      busy.current = false;
      setLoading(false);
    }
  }

  const checkOnReturn = useEffectEvent(() => {
    if (!openedSeller.current) return;
    openedSeller.current = false;
    if (checkout?.status === "review" || checkout?.status === "pending") void check();
  });

  useEffect(() => {
    const checkWhenFocused = () => checkOnReturn();
    window.addEventListener("focus", checkWhenFocused);
    return () => window.removeEventListener("focus", checkWhenFocused);
  }, []);

  if (!checkout) {
    const quote = "resume" in props ? props.resume.quote : props.quote;
    return (
      <div className="space-y-2">
        {quote ? (
          <p className="text-note text-muted">
            Authorize a checkout for {formatMoney(quote.totals.total)}. You review and pay on the seller’s site.
          </p>
        ) : null}
        {intent && (session.status !== "ready" || !session.info.account) ? (
          <p className="text-note text-muted">
            <a className="underline" href={`/signin?next=${encodeURIComponent(`/checkout/approve?id=${intent}`)}`}>
              Sign in to approve this quote from your Buyer Agent.
            </a>
          </p>
        ) : session.status === "ready" && !session.info.account ? (
          <p className="text-note text-muted">
            You can continue as a guest.{" "}
            {session.info.methods.email || session.info.methods.google ? (
              <a className="underline" href={`/signin?next=${encodeURIComponent(`/vois?q=${encodeURIComponent(domain)}`)}`}>
                Sign in to link the order to your account.
              </a>
            ) : null}
          </p>
        ) : null}
        <Button
          className="h-auto min-h-11 w-full whitespace-normal"
          type="button"
          onClick={() => void check()}
          disabled={loading || Boolean(intent && (session.status !== "ready" || !session.info.account))}
        >
          {loading ? "Checking with the seller…" : `${resumed ? "Retry" : "Authorize"} checkout with ${seller}`}
        </Button>
        {problem ? (
          <p role="alert" className="text-note text-muted">
            {problem}
          </p>
        ) : null}
        {resumed && attempt && mayDismiss ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              rememberCheckout(attempt.requestId);
              props.onChange(attempt.requestId);
            }}
          >
            Dismiss checkout attempt
          </Button>
        ) : null}
      </div>
    );
  }

  const messages = {
    review: "Review and pay on the seller’s site. Sign in there if prompted.",
    pending: `${seller} is waiting for payment confirmation.`,
    confirmed: `${seller} confirmed the order.`,
    closed: "The seller closed this checkout. Ask Vois for a new quote to try again.",
  };
  const open = checkout.status === "review" || checkout.status === "pending";
  const activeStep = checkout.status === "review" ? 1 : 2;
  return (
    <section className="space-y-3 rounded-panel border bg-surface p-3 sm:p-4" aria-label="Seller checkout">
      <ol className={styles.checkoutSteps} aria-label="Checkout progress">
        {steps.map((step, index) => (
          <li
            key={step}
            data-complete={index < activeStep || checkout.status === "confirmed"}
            aria-current={index === activeStep ? "step" : undefined}
          >
            <span aria-hidden="true" />
            {step}
          </li>
        ))}
      </ol>
      <div key={checkout.status} className={styles.status} role="status">
        <p className="font-medium">{messages[checkout.status]}</p>
        <p className="text-note text-muted">
          {formatMoney(checkout)}
          {checkout.order ? ` · Order ${checkout.order}` : ""}
        </p>
      </div>
      {problem ? (
        <p role="alert" className="text-note text-muted">
          {problem}
        </p>
      ) : null}
      {open ? (
        <div className="flex flex-wrap gap-2">
          {checkout.href ? (
            <a
              href={checkout.href}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => {
                openedSeller.current = true;
              }}
              className={cn(buttonVariants(), "h-auto min-h-11 min-w-0 whitespace-normal break-words")}
            >
              Continue on {domain}
              <ArrowUpRight className="size-4 shrink-0" aria-hidden="true" />
            </a>
          ) : null}
          <Button type="button" variant="secondary" onClick={() => void check()} disabled={loading}>
            {loading ? "Checking status…" : "Check payment status"}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
