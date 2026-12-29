"use client";

import type { BuyerDeal, BuyerDealStep } from "@xvois/onboarding/contract";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { TermsForm } from "@/components/deals/terms-form";
import { Section, Stage } from "@/components/page-container";
import { ToolPage } from "@/components/tool-page";
import { QuoteSlip } from "@/components/quote-slip";
import { BuyButton } from "@/components/sites/buy-button";
import { messageOf, Problem } from "@/components/sites/parts";
import { Badge, type Tone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CopyField } from "@/components/ui/copy-field";
import { Field } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { betterText, percentText, perUnitText, periodLabel, periodText, termsText } from "@/lib/deal-text";
import { changeDeal, type DealAnswer, readDeal } from "@/lib/deals-client";
import { BUY_NOTE, buyAction } from "@/lib/buy-link";
import { checkQuote, formatMoney, readSellerKey } from "@/lib/quote-check";
import { limitExample, parseLimit } from "@/lib/quote-desk";
import { plainText, SitesError } from "@/lib/sites-client";
import { formatDate } from "@/lib/utils";

function stateOf({ status, ended, decidedBy }: BuyerDeal): { label: string; tone: Tone } {
  if (status === "accepted" || status === "won") return { label: "Agreed", tone: "success" };
  if (status === "lost") return { label: "Closed", tone: "neutral" };
  if (ended) return { label: "Ended", tone: "attention" };
  if (decidedBy === "nobody") return { label: "Waiting for the seller", tone: "attention" };
  return { label: "Price ready", tone: "neutral" };
}

type Check = "verified" | "invalid" | "unchecked";

/** The page of one buyer. Whoever has its address can act, so it is not shown anywhere else. */
export function DealView({ token }: { token: string }) {
  const [answer, setAnswer] = useState<DealAnswer | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [busy, setBusy] = useState<BuyerDealStep["do"] | null>(null);
  const [problem, setProblem] = useState<unknown>(null);
  const [check, setCheck] = useState<Check>("unchecked");
  const [target, setTarget] = useState("");
  const [targetError, setTargetError] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        setAnswer(await readDeal(token, signal));
      } catch (error) {
        if (!signal?.aborted) setLoadError(error);
      }
    },
    [token],
  );
  useEffect(() => {
    const stop = new AbortController();
    void load(stop.signal);
    return () => stop.abort();
  }, [load]);

  const quote = answer?.quote;
  // This page can read a key only from XVOIS, which has it when the seller allowed that.
  useEffect(() => {
    setCheck("unchecked");
    if (!quote) return;
    let active = true;
    const { domain } = quote.merchant;
    readSellerKey(domain, quote.signature.keyId, { mode: "xvois" })
      .then((publicKey) => checkQuote(quote, { publicKey, now: Date.parse(quote.issuedAt), expected: { domain, offerId: quote.offer.id } }))
      .then(
        ({ status }) => active && setCheck(status === "verified" || status === "invalid" ? status : "unchecked"),
        () => undefined,
      );
    return () => {
      active = false;
    };
  }, [quote]);

  async function run(step: BuyerDealStep) {
    if (busy) return;
    setBusy(step.do);
    setProblem(null);
    try {
      setAnswer(await changeDeal(token, step));
      setTarget("");
    } catch (error) {
      setProblem(error);
      // Something is different from what is on the page.
      if (error instanceof SitesError && error.code === "CONFLICT") await load();
    } finally {
      setBusy(null);
    }
  }

  if (!answer) {
    return (
      <ToolPage title="Your price" lead={loadError ? "This page could not be opened." : "Loading your price..."}>
        {loadError ? (
          <div className="mx-auto mt-8 max-w-measure">
            <Problem>{messageOf(loadError)}</Problem>
          </div>
        ) : null}
      </ToolPage>
    );
  }

  const { deal } = answer;
  const { price, unit, monthly, status, ended } = deal;
  const seller = plainText(deal.seller);
  const open = status === "offered" || status === "asked";
  const priced = deal.decidedBy !== "nobody";
  const state = stateOf(deal);
  // Checked again here, so an address that is not safe never becomes a button.
  const payLink = buyAction(deal.payLink) ? deal.payLink : undefined;
  const { currency } = price.perUnit;

  function ask(event: FormEvent) {
    event.preventDefault();
    const amount = parseLimit(target, currency);
    if (amount === null || amount === "invalid") {
      setTargetError(`Enter an amount such as ${limitExample(currency)}.`);
      document.getElementById("deal-target")?.focus();
      return;
    }
    void run({ do: "ask", target: amount });
  }

  return (
    <ToolPage title={`Your price from ${seller}`} lead={<span className="break-words">{deal.domain}</span>}>
      <Stage className="mx-auto mt-8 max-w-bar">
        <QuoteSlip
          title={<p className="font-medium break-words">{plainText(deal.title)}</p>}
          seller={termsText(price, unit, monthly)}
          status={
            <Badge role="status" variant={state.tone}>
              {state.label}
            </Badge>
          }
          total={
            priced ? (
              <p className="display text-figure">{formatMoney(price.total)}</p>
            ) : (
              <p className="text-lead">{seller} has not answered yet. The price appears here.</p>
            )
          }
          totalNote={
            priced ? (
              <>
                {periodLabel(price, monthly)}. {perUnitText(price.perUnit, unit, monthly)}
                {price.discountBps > 0 ? `, ${percentText(price.discountBps)} off` : ""}.
                {open && !ended ? ` Valid until ${formatDate(deal.validUntil)}.` : ""}
              </>
            ) : (
              `The listed price would be ${formatMoney(price.total)} ${periodText(price, monthly)}.`
            )
          }
          signature={quote?.signature.value}
          tone={check === "verified" ? "success" : check === "invalid" ? "danger" : "neutral"}
          signatureNote={
            !quote
              ? "Not signed."
              : check === "verified"
                ? `Your browser verified the signature with the key that ${quote.merchant.domain} authorized XVOIS to publish.`
                : check === "invalid"
                  ? "The signature does not match this price. Do not rely on it."
                  : `Signed for ${quote.merchant.domain}. This page did not check the signature.`
          }
        >
          {problem ? <Problem>{messageOf(problem)}</Problem> : null}
          {priced && price.open.length > 0 ? (
            <div className="max-w-measure">
              <h2 className="font-medium">The final total can be different</h2>
              <ul className="mt-1 list-disc space-y-1 pl-4 text-muted">
                {price.open.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {status === "accepted" && payLink ? (
            <Notice tone="success">
              <p className="font-medium">You agreed to this price. {seller} sent a link to pay.</p>
              <p>
                {price.open.length > 0
                  ? `The price here is ${formatMoney(price.total)}. The costs above can be added to it.`
                  : `Pay only if it asks for ${formatMoney(price.total)}.`}
              </p>
              <p className="my-3">
                <BuyButton domain={deal.domain} to={payLink} />
              </p>
              <p className="text-note">{BUY_NOTE}</p>
            </Notice>
          ) : status === "accepted" || status === "won" ? (
            <Notice tone="success">
              <p className="font-medium">You agreed to this price.</p>
              <p>Nothing is ordered or paid. {seller} has your contact and tells you how to go on.</p>
              {status === "accepted" ? <p>A link to pay can appear here, so keep the address of this page.</p> : null}
            </Notice>
          ) : status === "lost" ? (
            <p>{seller} closed this request.</p>
          ) : ended === "changed" ? (
            <Notice tone="attention">This price ended, because {seller} does not offer it like this any more.</Notice>
          ) : ended ? (
            <Notice tone="attention">This price ended. Ask for a new one with the same or other terms below.</Notice>
          ) : (
            <>
              {deal.target ? (
                <Notice tone="neutral">
                  You asked for {perUnitText(deal.target, unit, monthly)}. The answer appears on this page.
                  {priced ? " Until then you can still agree to the price above." : ""}
                </Notice>
              ) : null}
              {priced && check !== "invalid" ? (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <Button aria-disabled={busy !== null} onClick={() => void run({ do: "accept", total: price.total.amount })}>
                    {busy === "accept" ? "Agreeing" : "Agree to this price"}
                  </Button>
                  <p className="text-note text-muted">This is not an order. Nothing is charged.</p>
                </div>
              ) : null}
              {deal.better.length > 0 ? (
                <div>
                  <p className="font-medium">A lower price for each {unit}</p>
                  <div className="mt-2 flex flex-col items-start gap-2">
                    {deal.better.map((better) => (
                      <Button
                        key={`${better.quantity} ${better.payment}`}
                        variant="secondary"
                        size="sm"
                        className="h-auto min-h-11 py-2 text-left whitespace-normal"
                        aria-disabled={busy !== null}
                        onClick={() => void run({ do: "terms", terms: { quantity: better.quantity, payment: better.payment } })}
                      >
                        {betterText(price, better, unit, monthly)}
                      </Button>
                    ))}
                  </div>
                </div>
              ) : null}
            </>
          )}
        </QuoteSlip>
      </Stage>

      {open && deal.maxQuantity > 0 ? (
        <Section id="deal-terms" title={ended ? "Get a new price" : "Change the terms"} description="The price follows from these two.">
          <TermsForm
            key={deal.updatedAt}
            id="terms"
            unit={unit}
            yearly={deal.yearly}
            start={{ quantity: price.quantity, payment: price.payment }}
            label={ended ? "Get a new price" : "See the new price"}
            busyLabel="Working out the price"
            busy={busy === "terms"}
            variant={ended ? "default" : "secondary"}
            onSubmit={(terms) => void run({ do: "terms", terms })}
          />
        </Section>
      ) : null}

      {open && !ended && priced && deal.asksLeft > 0 ? (
        <Section id="deal-ask" title="Ask for another price" description={`${seller} decides. The price above stays open while you wait.`}>
          <form noValidate onSubmit={ask} className="max-w-measure">
            <Field
              id="deal-target"
              label={`Your price for one ${unit} in ${currency}`}
              inputMode="decimal"
              autoComplete="off"
              value={target}
              error={targetError}
              help={`You can ask ${deal.asksLeft} more ${deal.asksLeft === 1 ? "time" : "times"}.`}
              onChange={(event) => {
                setTarget(event.target.value);
                setTargetError(null);
              }}
              action={
                <Button type="submit" variant="secondary" aria-disabled={busy !== null}>
                  {busy === "ask" ? "Asking" : "Ask the seller"}
                </Button>
              }
            />
          </form>
        </Section>
      ) : null}

      <Section id="deal-address" title="Come back later" description="Only this address opens your price. Keep it to yourself.">
        <CopyField label="Address of this page" value={window.location.href} />
      </Section>
    </ToolPage>
  );
}
