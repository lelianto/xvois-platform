"use client";

import { type FormEvent, useState } from "react";
import { ToolPage } from "@/components/tool-page";
import { Button, LINE_LINK } from "@/components/ui/button";
import { Choices } from "@/components/ui/choices";
import { CodeBlock } from "@/components/ui/code-block";
import { Field } from "@/components/ui/field";
import { minorUnitDigits } from "@/lib/agent/offers";
import type { ComparedOffer, OfferComparisonRequest, OfferComparisonResult } from "@/lib/offer-comparison";
import { checkQuote, formatMoney, readSellerKey } from "@/lib/quote-check";

const currencies = ["USD", "IDR", "EUR", "GBP"] as const;

function readBudget(value: string, currency: string): number | undefined {
  const digits = minorUnitDigits(currency);
  const [whole, fraction = ""] = value.trim().split(".");
  if (!/^\d{1,10}(?:\.\d+)?$/.test(value.trim()) || !whole || fraction.length > digits) return undefined;
  const amount = Number(whole) * 10 ** digits + Number(fraction.padEnd(digits, "0"));
  return amount > 0 && amount <= 1_000_000_000 ? amount : undefined;
}

async function verifyOffers(result: OfferComparisonResult) {
  const requests = new Map<string, Promise<string>>();
  async function verified(offers: ComparedOffer[]) {
    const checked = await Promise.all(
      offers.map(async (offer) => {
        const { quote, domain, keyUrl } = offer;
        const identity = `${keyUrl}#${quote.signature.keyId}`;
        try {
          const pending =
            requests.get(identity) ??
            readSellerKey(domain, quote.signature.keyId, {
              mode: keyUrl.startsWith("/") ? "xvois" : "seller",
            });
          requests.set(identity, pending);
          const check = await checkQuote(quote, {
            publicKey: await pending,
            now: Date.now(),
            expected: { domain, offerId: quote.offer.id },
          });
          return check.status === "verified" ? offer : undefined;
        } catch {
          return undefined;
        }
      }),
    );
    return checked.filter((offer) => offer !== undefined);
  }
  const [firm, estimates] = await Promise.all([verified(result.firm), verified(result.estimates)]);
  return { ...result, firm, estimates, unverified: result.firm.length + result.estimates.length - firm.length - estimates.length };
}

function OfferList({ offers, estimated }: { offers: ComparedOffer[]; estimated?: boolean }) {
  return (
    <ul className="mt-3 space-y-4">
      {offers.map(({ domain, title, source, keyUrl, packs, includedEmails, quote }) => (
        <li key={quote.quoteId} className="min-w-0 rounded-panel border p-4">
          <h3 className="break-words font-medium">{title}</h3>
          <p className="break-words text-muted">{domain}</p>
          <p className="mt-2 font-medium">{formatMoney(quote.totals.total)}</p>
          <p className="text-note">
            {packs} {packs === 1 ? "pack" : "packs"} · {includedEmails.toLocaleString("en-US")} emails
          </p>
          {estimated ? <p className="mt-2 text-note text-muted">{quote.basisReasons.join(" ")}</p> : null}
          <p className="mt-2 text-note text-muted">
            Valid until <time dateTime={quote.validUntil}>{new Date(quote.validUntil).toLocaleString()}</time>
          </p>
          <p className="mt-3 flex flex-wrap gap-x-3 gap-y-2">
            <a className={LINE_LINK} href={source}>
              Price source
            </a>
            <a className={LINE_LINK} href={keyUrl}>
              Verification key
            </a>
          </p>
          <details className="mt-3">
            <summary className="cursor-pointer text-note font-medium">Signed quote</summary>
            <div className="mt-2">
              <CodeBlock>{JSON.stringify(quote, null, 2)}</CodeBlock>
            </div>
          </details>
        </li>
      ))}
    </ul>
  );
}

export function OfferComparison() {
  const [result, setResult] = useState<(OfferComparisonResult & { unverified: number }) | null>(null);
  const [period, setPeriod] = useState<OfferComparisonRequest["period"]>("once");
  const [currency, setCurrency] = useState<(typeof currencies)[number]>("USD");
  const [emailError, setEmailError] = useState("");
  const [budgetError, setBudgetError] = useState("");
  const [error, setError] = useState("");
  const [waiting, setWaiting] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (waiting) return;
    const fields = event.currentTarget.elements;
    const emailInput = fields.namedItem("emails") as HTMLInputElement;
    const budgetInput = fields.namedItem("maxTotal") as HTMLInputElement;
    const emailText = emailInput.value.trim();
    const emails = Number(emailText);
    const maxTotal = readBudget(budgetInput.value, currency);
    setEmailError("");
    setBudgetError("");
    setError("");
    setResult(null);
    if (!/^\d+$/.test(emailText) || !Number.isInteger(emails) || emails < 1 || emails > 100_000_000) {
      setEmailError("Enter a whole number from 1 to 100,000,000.");
      emailInput.focus();
      return;
    }
    if (maxTotal === undefined) {
      setBudgetError("Enter a positive maximum total with the correct decimal places for the currency.");
      budgetInput.focus();
      return;
    }
    setWaiting(true);
    try {
      const response = await fetch("/api/offer-comparison", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ emails, period, currency, maxTotal }),
      });
      if (!response.ok) throw new Error("The comparison could not run.");
      setResult(await verifyOffers((await response.json()) as OfferComparisonResult));
    } catch {
      setError("The comparison could not run. Try again shortly.");
    } finally {
      setWaiting(false);
    }
  }

  const coverage = result?.coverage;
  return (
    <ToolPage title="Compare email sending offers" lead="Search participating sellers by the emails you need and the most you can spend.">
      <div className="mx-auto mt-8 max-w-measure">
        <form className="space-y-4" onSubmit={submit} noValidate>
          <Field
            id="comparison-emails"
            name="emails"
            label="Emails needed"
            inputMode="numeric"
            error={emailError}
            onChange={() => setEmailError("")}
          />
          <Choices
            legend="Billing period"
            name="period"
            value={period}
            options={[
              { value: "once", label: "One-time purchase" },
              { value: "per_month", label: "Monthly" },
            ]}
            onChange={setPeriod}
          />
          <Choices
            legend="Currency"
            name="currency"
            value={currency}
            options={currencies.map((code) => ({ value: code, label: code }))}
            onChange={(code) => {
              setCurrency(code);
              setBudgetError("");
            }}
          />
          <Field
            id="comparison-total"
            name="maxTotal"
            label="Maximum total"
            inputMode="decimal"
            error={budgetError}
            onChange={() => setBudgetError("")}
          />
          <Button type="submit" disabled={waiting}>
            {waiting ? "Comparing…" : "Compare offers"}
          </Button>
          {error ? (
            <p role="alert" className="text-danger">
              {error}
            </p>
          ) : null}
        </form>
        <div aria-live="polite">
          {coverage ? (
            <p data-testid="comparison-coverage" className="mt-8 text-muted">
              {coverage.checked} of {coverage.sellers} sellers fully checked · {coverage.timedOut} timed out · {coverage.unavailable}{" "}
              unavailable
            </p>
          ) : null}
          {result?.unverified ? (
            <p className="mt-2 text-muted">The browser could not verify {result.unverified} quotes with the sellers’ published keys.</p>
          ) : null}
          {result ? (
            <div className="mt-4 space-y-6">
              <section data-testid="comparison-firm">
                <h2 className="text-heading">Verified totals within budget</h2>
                {result.firm.length ? (
                  <OfferList offers={result.firm} />
                ) : (
                  <p className="mt-2 text-muted">No total was confirmed within budget.</p>
                )}
              </section>
              {result.estimates.length ? (
                <section data-testid="comparison-estimates">
                  <h2 className="text-heading">Estimated totals</h2>
                  <p className="mt-2 text-muted">The final amount can exceed the budget when missing costs are added.</p>
                  <OfferList offers={result.estimates} estimated />
                </section>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </ToolPage>
  );
}
