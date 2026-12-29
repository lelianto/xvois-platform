"use client";

import type { DealTerms } from "@xvois/onboarding/contract";
import type { Quote } from "@xvois/trust";
import { type FormEvent, useEffect, useState } from "react";
import { TermsForm } from "@/components/deals/terms-form";
import { Section, Stage } from "@/components/page-container";
import { QuoteSlip } from "@/components/quote-slip";
import { Badge, type Tone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Choices } from "@/components/ui/choices";
import { Field } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { betterText, parsePercent, percentText, perUnitText, periodLabel, periodText, termsText } from "@/lib/deal-text";
import {
  agree,
  askSeller,
  changeTerms,
  DEMO_NAME,
  DEMO_OFFER,
  DEMO_RULE,
  DEMO_SELLER,
  type DemoDeal,
  type DemoEvent,
  decide,
  openDemo,
  priceDemo,
  signDemo,
} from "@/lib/demo-deal";
import { checkQuote, formatMoney } from "@/lib/quote-check";
import { limitExample, parseLimit } from "@/lib/quote-desk";

type Role = "buyer" | "seller";
type Signed = { quote: Quote; publicKey: string };
type Check = "verified" | "invalid" | "unchecked";

const START: DealTerms = { quantity: 40, payment: "monthly" };
const { unit, currency } = DEMO_OFFER;
/** The owner can go below the rules, but not to nothing by a slip of the hand. */
const MOST_BPS = 9_000;

const WHO: Record<DemoEvent["by"], string> = { buyer: "Buyer", agent: "Seller's agent", owner: "Seller, a person" };
const WHAT: Record<DemoEvent["what"], (money: string) => string> = {
  offered: (money) => `offered ${money}`,
  asked: (money) => (money ? `asked for ${money} per ${unit} a month` : "asked for a price"),
  kept: (money) => `kept the price at ${money}`,
  accepted: (money) => `agreed to ${money}`,
};

function stateOf({ status, decidedBy }: DemoDeal): { label: string; tone: Tone } {
  if (status === "accepted") return { label: "Agreed", tone: "success" };
  if (decidedBy === "nobody") return { label: "Waiting for the seller", tone: "attention" };
  return { label: "Price ready", tone: "neutral" };
}

/** One visitor plays both sides of an example deal. Only this component holds it. */
export function DealDemo({ start = START }: { start?: DealTerms }) {
  const [role, setRole] = useState<Role>("buyer");
  const [deal, setDeal] = useState<DemoDeal>(() => openDemo(start));
  const [problem, setProblem] = useState<string | null>(null);

  function run(step: (deal: DemoDeal) => DemoDeal) {
    try {
      setDeal(step(deal));
      setProblem(null);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "That did not work. Start again.");
    }
  }

  const waiting = deal.status === "asked";
  return (
    <>
      <div className="mx-auto mt-8 flex max-w-bar flex-wrap items-end justify-between gap-4">
        <Choices
          legend="You are the"
          name="demo-role"
          value={role}
          options={[
            { value: "buyer", label: "Buyer" },
            { value: "seller", label: "Seller" },
          ]}
          onChange={setRole}
        />
        <Button
          variant="secondary"
          onClick={() => {
            setDeal(openDemo(START));
            setProblem(null);
            setRole("buyer");
          }}
        >
          Start again
        </Button>
      </div>
      {problem ? (
        <Notice tone="danger" role="alert" className="mx-auto mt-4 max-w-bar">
          {problem}
        </Notice>
      ) : null}
      {role === "buyer" ? (
        <BuyerSide deal={deal} run={run} onSeller={waiting ? () => setRole("seller") : undefined} />
      ) : (
        <SellerSide key={deal.history.length} deal={deal} run={run} onBuyer={() => setRole("buyer")} />
      )}
      <Section id="demo-history" title="What happened" description="Agents and people are named apart, so you see who decided.">
        <ol className="space-y-2">
          {deal.history.map((event, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: events are only ever added at the end.
            <li key={index}>
              <span className="font-medium">{WHO[event.by]}</span> {WHAT[event.what](event.money ? formatMoney(event.money) : "")}
            </li>
          ))}
        </ol>
      </Section>
    </>
  );
}

type Run = (step: (deal: DemoDeal) => DemoDeal) => void;

/** Signs each price that somebody stands behind, and checks it as the page of a real deal does. */
function useSignature(deal: DemoDeal): { check: Check; quote?: Quote; changed: boolean; change: (changed: boolean) => void } {
  const [signed, setSigned] = useState<Signed | null>(null);
  const [changed, setChanged] = useState(false);
  const [check, setCheck] = useState<Check>("unchecked");
  const { price, decidedBy } = deal;

  // biome-ignore lint/correctness/useExhaustiveDependencies: only another price needs another signature.
  useEffect(() => {
    let active = true;
    setSigned(null);
    setChanged(false);
    if (decidedBy === "nobody") return;
    // A browser without Ed25519 shows the price without a signature.
    signDemo(deal).then(
      (made) => active && setSigned(made),
      () => undefined,
    );
    return () => {
      active = false;
    };
  }, [price, decidedBy]);

  const quote = signed && changed ? secretlyCheaper(signed.quote) : signed?.quote;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `quote` follows from these two.
  useEffect(() => {
    let active = true;
    setCheck("unchecked");
    if (!signed || !quote) return;
    const expected = { domain: DEMO_SELLER, offerId: DEMO_OFFER.id };
    void checkQuote(quote, { publicKey: signed.publicKey, now: Date.parse(quote.issuedAt), expected }).then(({ status }) => {
      if (active) setCheck(status === "verified" || status === "invalid" ? status : "unchecked");
    });
    return () => {
      active = false;
    };
  }, [signed, changed]);

  return { check, quote, changed, change: setChanged };
}

/** What a dishonest page or agent in between could do. */
function secretlyCheaper(quote: Quote): Quote {
  const total = { ...quote.totals.total, amount: Math.round(quote.totals.total.amount / 2) };
  return { ...quote, totals: { ...quote.totals, total } };
}

function BuyerSide({ deal, run, onSeller }: { deal: DemoDeal; run: Run; onSeller?: () => void }) {
  const { price } = deal;
  const { check, quote, changed, change } = useSignature(deal);
  const [target, setTarget] = useState("");
  const [targetError, setTargetError] = useState<string | null>(null);
  const priced = deal.decidedBy !== "nobody";
  const open = deal.status !== "accepted";
  const state = stateOf(deal);
  const better = open && deal.decidedBy === "rules" ? priceDemo(price).better : [];

  function ask(event: FormEvent) {
    event.preventDefault();
    const amount = parseLimit(target, currency);
    if (amount === null || amount === "invalid") {
      setTargetError(`Enter an amount such as ${limitExample(currency)}.`);
      document.getElementById("demo-target")?.focus();
      return;
    }
    setTarget("");
    run((now) => askSeller(now, amount));
  }

  return (
    <>
      <Stage className="mx-auto mt-4 max-w-bar">
        <QuoteSlip
          title={<p className="font-medium">{`${DEMO_OFFER.title}, ${DEMO_NAME}`}</p>}
          seller={termsText(price, unit, true)}
          status={
            <Badge role="status" variant={state.tone}>
              {state.label}
            </Badge>
          }
          total={
            priced ? (
              <p className="display text-figure">{formatMoney(quote?.totals.total ?? price.total)}</p>
            ) : (
              <p className="text-lead">The seller has not answered yet. The price appears here.</p>
            )
          }
          totalNote={
            priced
              ? `${periodLabel(price, true)}. ${perUnitText(price.perUnit, unit, true)}${price.discountBps > 0 ? `, ${percentText(price.discountBps)} off` : ""}.`
              : `The listed price would be ${formatMoney(price.total)} ${periodText(price, true)}.`
          }
          signature={quote?.signature.value}
          tone={check === "verified" ? "success" : check === "invalid" ? "danger" : "neutral"}
          signatureNote={
            check === "verified"
              ? "Your browser checked the signature: this is the price that was signed. The key was made for this example."
              : check === "invalid"
                ? "The signature does not match this price. Do not rely on it."
                : priced
                  ? "Not checked."
                  : "Not signed."
          }
        >
          {open ? (
            <>
              {onSeller ? (
                <Notice tone="attention">
                  <p>
                    {deal.target
                      ? `You asked for ${perUnitText(deal.target, unit, true)}. `
                      : "This quantity is above what the agent may price. "}
                    Only a person can answer that.
                  </p>
                  <Button variant="secondary" size="sm" className="mt-3" onClick={onSeller}>
                    Answer as the seller
                  </Button>
                </Notice>
              ) : null}
              {priced ? (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  {check === "invalid" ? null : (
                    <Button onClick={() => run((now) => agree(now, price.total.amount))}>Agree to this price</Button>
                  )}
                  {quote ? (
                    <Button variant="secondary" onClick={() => change(!changed)}>
                      {changed ? "Put the real price back" : "Change the price in secret"}
                    </Button>
                  ) : null}
                </div>
              ) : null}
              {better.length > 0 ? (
                <div>
                  <p className="font-medium">A lower price for each {unit}</p>
                  <div className="mt-2 flex flex-col items-start gap-2">
                    {better.map((item) => (
                      <Button
                        key={`${item.quantity} ${item.payment}`}
                        variant="secondary"
                        size="sm"
                        className="h-auto min-h-11 py-2 text-left whitespace-normal"
                        onClick={() => run((now) => changeTerms(now, { quantity: item.quantity, payment: item.payment }))}
                      >
                        {betterText(price, item, unit, true)}
                      </Button>
                    ))}
                  </div>
                </div>
              ) : null}
            </>
          ) : (
            <Notice tone="success">
              <p className="font-medium">You agreed to this price.</p>
              <p>In a real deal, the seller now sends you a link to pay. XVOIS takes no payment.</p>
            </Notice>
          )}
        </QuoteSlip>
      </Stage>
      {open ? (
        <>
          <Section id="demo-terms" title="Change the terms" description="The same terms always give the same price.">
            <TermsForm
              key={deal.history.length}
              id="demo"
              unit={unit}
              yearly
              start={price}
              label="See the new price"
              busyLabel="Working out the price"
              busy={false}
              variant="secondary"
              onSubmit={(terms) => run((now) => changeTerms(now, terms))}
            />
          </Section>
          {priced ? (
            <Section
              id="demo-ask"
              title="Ask for another price"
              description="The agent does not give in. It passes your price to the seller."
            >
              <form noValidate onSubmit={ask} className="max-w-measure">
                <Field
                  id="demo-target"
                  label={`Your price for one ${unit} a month in ${currency}`}
                  inputMode="decimal"
                  autoComplete="off"
                  value={target}
                  error={targetError}
                  onChange={(event) => {
                    setTarget(event.target.value);
                    setTargetError(null);
                  }}
                  action={
                    <Button type="submit" variant="secondary">
                      Ask the seller
                    </Button>
                  }
                />
              </form>
            </Section>
          ) : null}
        </>
      ) : null}
    </>
  );
}

const RULES = [
  `The listed price is ${formatMoney({ amount: DEMO_OFFER.amount, currency })} per ${unit} a month.`,
  ...DEMO_RULE.volume.map(({ from, discountBps }) => `From ${from} ${unit}s: ${percentText(discountBps)} off.`),
  `Paid a year in advance: ${percentText(DEMO_RULE.yearlyBps ?? 0)} off.`,
  `Never more than ${percentText(DEMO_RULE.maxDiscountBps)} off, and never more than ${DEMO_RULE.maxQuantity} ${unit}s, without you.`,
];

function SellerSide({ deal, run, onBuyer }: { deal: DemoDeal; run: Run; onBuyer: () => void }) {
  const { price } = deal;
  const [discount, setDiscount] = useState("");
  const [error, setError] = useState<string | null>(null);

  function offer(event: FormEvent) {
    event.preventDefault();
    const bps = parsePercent(discount);
    if (bps === undefined || bps === "invalid" || bps >= MOST_BPS) {
      setError(`Enter a discount of less than ${percentText(MOST_BPS)}, for example 18.`);
      document.getElementById("demo-discount")?.focus();
      return;
    }
    run((now) => decide(now, { do: "offer", discountBps: bps }));
  }

  return (
    <>
      <Stage className="mx-auto mt-4 max-w-bar">
        <div className="space-y-6 rounded-panel bg-surface p-4 shadow-panel sm:p-6">
          <div>
            <h2 className="text-heading">{termsText(price, unit, true)}</h2>
            <p className="mt-2 text-muted">
              {deal.decidedBy === "nobody"
                ? `More than ${DEMO_RULE.maxQuantity} ${unit}s, so your agent gave no price. The listed price would be ${formatMoney(price.total)} ${periodText(price, true)}.`
                : `The price now is ${formatMoney(price.total)} ${periodText(price, true)}, ${percentText(price.discountBps)} off.`}
            </p>
          </div>
          {deal.status === "asked" ? (
            <>
              {deal.target ? <p className="font-medium">The buyer asks for {perUnitText(deal.target, unit, true)}.</p> : null}
              <form noValidate onSubmit={offer}>
                <Field
                  id="demo-discount"
                  label="Discount in percent"
                  inputMode="decimal"
                  autoComplete="off"
                  value={discount}
                  error={error}
                  help="You can go further than your rules. Your agent cannot."
                  onChange={(event) => {
                    setDiscount(event.target.value);
                    setError(null);
                  }}
                  action={<Button type="submit">Offer this price</Button>}
                />
              </form>
              <Button variant="secondary" onClick={() => run((now) => decide(now, { do: "keep" }))}>
                {deal.decidedBy === "nobody" ? "Offer the listed price" : "Keep the price"}
              </Button>
            </>
          ) : (
            <Notice tone={deal.status === "accepted" ? "success" : "neutral"}>
              <p>
                {deal.status === "accepted"
                  ? "The buyer agreed. In a real deal, you now send a link to pay."
                  : deal.decidedBy === "owner"
                    ? "Your answer is with the buyer."
                    : "Your agent answered this alone, inside your rules. There is nothing to do."}
              </p>
              <Button variant="secondary" size="sm" className="mt-3" onClick={onBuyer}>
                See it as the buyer
              </Button>
            </Notice>
          )}
        </div>
      </Stage>
      <Section id="demo-rules" title="Your rules" description="You set them once. No text from a buyer can change them.">
        <ul className="list-disc space-y-1 pl-4">
          {RULES.map((rule) => (
            <li key={rule}>{rule}</li>
          ))}
        </ul>
      </Section>
    </>
  );
}
