"use client";

import { type FormEvent, useRef, useState } from "react";
import { AskBox } from "@/components/sites/ask-box";
import { BuyButton } from "@/components/sites/buy-button";
import { messageOf } from "@/components/sites/parts";
import { Button, LINE_LINK } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { demoPaymentPath } from "@/lib/quote-path";
import { askAgent, reportAgent } from "@/lib/sites-client";

export function AskAgent({
  domain,
  examples,
  demoOffers,
  voiceEnabled,
}: {
  domain: string;
  examples: readonly string[];
  demoOffers: readonly string[];
  voiceEnabled?: boolean;
}) {
  const focus = useRef<{ domain: string; offerId?: string }>({ domain });
  const offerId = () => (focus.current.domain === domain ? focus.current.offerId : undefined);
  const remember = (answer: Awaited<ReturnType<typeof askAgent>>) => {
    if (answer.answered && answer.offerIds?.length) {
      focus.current = answer.offerIds.length === 1 ? { domain, offerId: answer.offerIds[0] } : { domain };
    }
  };
  return (
    <AskBox
      key={domain}
      ask={async (question) => {
        const answer = await askAgent(domain, question, offerId());
        remember(answer);
        return answer;
      }}
      voice={
        voiceEnabled
          ? async (audio, signal) => {
              const response = await fetch(`/agents/${encodeURIComponent(domain)}/voice`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ audio, offerId: offerId() }),
                signal,
              });
              if (!response.ok) throw new Error("Voice is unavailable.");
              const result = await response.json();
              remember(result.answer);
              return result;
            }
          : undefined
      }
      actions={(answer) => {
        const [offer] = answer.offerIds ?? [];
        if (!answer.answered || answer.offerIds?.length !== 1 || !offer) return null;
        const demo = demoOffers.includes(offer);
        if (!answer.buyUrl && !demo) return null;
        return (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <BuyButton domain={domain} to={answer.buyUrl} />
            {demo ? (
              <p className="text-note">
                <a className={LINE_LINK} href={demoPaymentPath(domain, offer)}>
                  Try demo checkout
                </a>
                <span className="text-muted"> · No charge</span>
              </p>
            ) : null}
          </div>
        );
      }}
      examples={examples}
      help="Sign in and pay on the seller’s website. Keep passwords and card numbers out of chat."
    />
  );
}

export function ReportAgent({ domain }: { domain: string }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<"writing" | "sending" | "sent">("writing");
  const field = useRef<HTMLTextAreaElement>(null);

  async function send(event: FormEvent) {
    event.preventDefault();
    if (state === "sending") return;
    if (!reason.trim()) {
      setError("Say what is wrong first.");
      field.current?.focus();
      return;
    }
    setError(null);
    setState("sending");
    try {
      await reportAgent(domain, reason.trim());
      setState("sent");
    } catch (problem) {
      setError(messageOf(problem));
      setState("writing");
      field.current?.focus();
    }
  }

  if (state === "sent") return <p role="status">Thank you. XVOIS received your report and will look at it.</p>;
  if (!open) {
    return (
      <Button variant="secondary" onClick={() => setOpen(true)}>
        Report this agent
      </Button>
    );
  }
  return (
    <form noValidate onSubmit={(event) => void send(event)} className="max-w-measure">
      <Label htmlFor="report-reason">What is wrong?</Label>
      <Textarea
        ref={field}
        id="report-reason"
        autoFocus
        rows={3}
        maxLength={1000}
        value={reason}
        aria-invalid={Boolean(error)}
        aria-describedby={error ? "report-error report-help" : "report-help"}
        onChange={(event) => {
          setReason(event.target.value);
          setError(null);
        }}
        className="mt-2"
      />
      {error ? (
        <p id="report-error" role="alert" className="mt-2 text-note font-medium text-danger">
          {error}
        </p>
      ) : null}
      <p id="report-help" className="mt-2 text-note text-muted">
        For example a wrong price, or a website that pretends to be somebody else. XVOIS reads this, not the seller.
      </p>
      <Button type="submit" className="mt-4" aria-disabled={state === "sending"}>
        {state === "sending" ? "Sending" : "Send the report"}
      </Button>
    </form>
  );
}
