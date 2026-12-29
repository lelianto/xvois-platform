"use client";

import { CheckCircle2, CircleHelp, Clock, XCircle } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Quote } from "@xvois/trust";
import { Split, Stage } from "@/components/page-container";
import { ToolPage } from "@/components/tool-page";
import { QuoteSlip } from "@/components/quote-slip";
import { BuyButton } from "@/components/sites/buy-button";
import { Badge, type Tone } from "@/components/ui/badge";
import { Button, buttonVariants, LINE_LINK } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { SelectRow } from "@/components/ui/select-row";
import { BUY_NOTE } from "@/lib/buy-link";
import {
  acceptQuote,
  checkQuote,
  checkReceipt,
  formatCountdown,
  formatMoney,
  type QuoteCheck,
  type QuoteKeyMode,
  readSellerKey,
  SellerKeyError,
} from "@/lib/quote-check";
import { type DeskOffer, limitExample, parseLimit } from "@/lib/quote-desk";
import { agentPath, demoPaymentPath, quotePath } from "@/lib/quote-path";

type Check = QuoteCheck | { status: "checking" } | { status: "unchecked"; reason: string };

const STATUS: Record<Check["status"], { label: string; tone: Tone; icon: ReactNode }> = {
  checking: { label: "Checking", tone: "neutral", icon: null },
  verified: { label: "Verified", tone: "success", icon: <CheckCircle2 className="size-4" aria-hidden="true" /> },
  expired: { label: "Expired", tone: "attention", icon: <Clock className="size-4" aria-hidden="true" /> },
  invalid: { label: "Invalid", tone: "danger", icon: <XCircle className="size-4" aria-hidden="true" /> },
  unchecked: { label: "Not checked", tone: "attention", icon: <CircleHelp className="size-4" aria-hidden="true" /> },
  unsupported: { label: "Not checked", tone: "attention", icon: <CircleHelp className="size-4" aria-hidden="true" /> },
};

async function post(path: string, body: unknown): Promise<Record<string, unknown>> {
  let response: Response;
  let answer: { error?: { message?: string } } & Record<string, unknown>;
  try {
    response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    answer = await response.json();
  } catch {
    throw new Error("XVOIS could not be reached. Try again.");
  }
  if (!response.ok) throw new Error(answer.error?.message ?? "XVOIS could not answer. Try again.");
  return answer;
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : "Something went wrong. Try again.");

export function QuoteDesk(props: {
  seller: { name: string; domain: string };
  offers: readonly DeskOffer[];
  initialOfferId?: string;
  /** False while the seller has no key or no current proof of its domain. */
  canQuote: boolean;
  /** What a visitor should know before asking for a quote. */
  notice?: ReactNode;
  keyMode?: QuoteKeyMode;
  website?: string;
}) {
  const { seller, offers, canQuote, keyMode = "seller", website } = props;
  const [offerId, setOfferId] = useState(() => offers.find(({ id }) => id === props.initialOfferId)?.id ?? offers[0]?.id ?? "");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [original, setOriginal] = useState<Quote | null>(null);
  const [sellerKey, setSellerKey] = useState<string | null>(null);
  const [check, setCheck] = useState<Check>({ status: "checking" });
  const [now, setNow] = useState(0);
  const [limitText, setLimitText] = useState("");
  const [busy, setBusy] = useState<"quote" | "agree" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [agreed, setAgreed] = useState<string | null>(null);
  const panel = useRef<HTMLElement>(null);
  /** Answers to an earlier request are dropped when the visitor has moved on. */
  const turn = useRef(0);

  const offer = offers.find((item) => item.id === offerId);
  const currency = quote?.totals.total.currency ?? offer?.currency ?? "IDR";
  const limit = parseLimit(limitText, currency);
  const expired = quote !== null && now >= Date.parse(quote.validUntil);

  useEffect(() => {
    if (!quote) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [quote]);

  // The signature is checked again whenever the quote changes, and once more when it expires.
  useEffect(() => {
    if (!quote || !sellerKey) return;
    let active = true;
    const at = expired ? Date.parse(quote.validUntil) : Date.now();
    checkQuote(quote, { publicKey: sellerKey, now: at, expected: { domain: seller.domain, offerId } }).then(
      (result) => active && setCheck(result),
      () => active && setCheck({ status: "invalid", reason: "The quote could not be read." }),
    );
    return () => {
      active = false;
    };
  }, [quote, sellerKey, expired, seller.domain, offerId]);

  function choose(id: string) {
    turn.current += 1;
    setOfferId(id);
    setQuote(null);
    setOriginal(null);
    setSellerKey(null);
    setError(null);
    setAgreed(null);
    setBusy(null);
  }

  /** Where the columns are stacked, the quote is below the list, so it is brought into view. */
  function select(id: string) {
    // The same digits are another amount in another currency.
    if (offers.find((item) => item.id === id)?.currency !== offer?.currency) setLimitText("");
    choose(id);
    // A link to this page then opens the same offer.
    window.history.replaceState(null, "", quotePath(seller.domain, id));
    if (window.matchMedia("(width < 64rem)").matches) {
      window.requestAnimationFrame(() => panel.current?.scrollIntoView({ block: "nearest" }));
    }
  }

  async function requestQuote() {
    if (!offer) return;
    choose(offer.id);
    const mine = turn.current;
    setBusy("quote");
    try {
      const { quote: next } = (await post("/api/quotes", { seller: seller.domain, offerId: offer.id })) as { quote: Quote };
      if (mine !== turn.current) return;
      setCheck({ status: "checking" });
      setNow(Date.now());
      setQuote(next);
      setOriginal(next);
      setBusy(null);
      panel.current?.scrollIntoView({ block: "nearest" });
      const key = await readSellerKey(seller.domain, next.signature.keyId, { mode: keyMode });
      if (mine === turn.current) setSellerKey(key);
    } catch (problem) {
      if (mine !== turn.current) return;
      setBusy(null);
      if (problem instanceof SellerKeyError) {
        setCheck({ status: problem.code === "SELLER_KEY_REFUSED" ? "invalid" : "unchecked", reason: problem.message });
      } else setError(messageOf(problem));
    }
  }

  async function agree() {
    if (!quote || !sellerKey || check.status !== "verified" || limit === "invalid" || Date.now() >= Date.parse(quote.validUntil)) return;
    const mine = turn.current;
    setBusy("agree");
    setError(null);
    try {
      const currentKey = await readSellerKey(seller.domain, quote.signature.keyId, { mode: keyMode });
      if (currentKey !== sellerKey)
        throw new SellerKeyError("SELLER_KEY_REFUSED", "The seller’s verification key has changed. Request a new quote.");
      if (mine !== turn.current) return;
      const { buyerKey, acceptance } = await acceptQuote(quote, limit === null ? null : { amount: limit, currency });
      const { receipt } = await post("/api/quotes/agree", { quote, buyerKey, acceptance });
      const signed = await checkReceipt(receipt, { quote, buyerKey, publicKey: sellerKey });
      if (mine !== turn.current) return;
      if (signed) setAgreed(String(receipt));
      else setError("The receipt is not signed by the seller, so there is no agreement.");
    } catch (problem) {
      if (mine === turn.current) {
        if (problem instanceof SellerKeyError) {
          setSellerKey(null);
          setCheck({ status: problem.code === "SELLER_KEY_REFUSED" ? "invalid" : "unchecked", reason: problem.message });
        } else setError(messageOf(problem));
      }
    } finally {
      if (mine === turn.current) setBusy(null);
    }
  }

  function changePrice() {
    if (!quote) return;
    const next = structuredClone(quote);
    next.totals.total.amount += 1;
    setAgreed(null);
    setError(null);
    setCheck({ status: "checking" });
    setQuote(next);
  }

  const status = STATUS[check.status];
  const invalidQuote = quote !== null && check.status === "invalid";
  const sellerLink = quote?.checkoutUrl ? (check.status === "verified" && !expired ? quote.checkoutUrl : undefined) : offer?.buyUrl;
  const changed = quote !== original;

  return (
    <ToolPage
      trail={[{ label: `Ask ${seller.name}`, href: agentPath(seller.domain) }]}
      title="Get a signed quote"
      lead={
        <>
          Choose an offer from <span className="font-medium">{seller.name}</span> and check the signed price before going to the seller.
        </>
      }
    >
      {props.notice}
      <Split className="mt-8 pb-24 sm:pb-0">
        <section aria-labelledby="offers-title">
          <h2 id="offers-title" className="text-heading">
            Offers
          </h2>
          {offers.length === 0 ? (
            <p className="mt-4 text-muted">There are no current offers from {seller.name}. Come back later.</p>
          ) : (
            <ul className="mt-4 space-y-2">
              {offers.map((item) => (
                <li key={item.id}>
                  <SelectRow
                    testId={`offer-${item.id}`}
                    selected={item.id === offerId}
                    onSelect={() => select(item.id)}
                    title={item.title}
                    value={item.price ? [item.price, item.billing].filter(Boolean).join(" ") : "Ask the seller"}
                    detail={item.description}
                  />
                </li>
              ))}
            </ul>
          )}
        </section>

        {offer ? (
          <section ref={panel} aria-labelledby="quote-title" className="min-w-0">
            <h2 id="quote-title" className="text-heading">
              {quote ? "Signed quote" : "Quote"}
            </h2>
            {error ? (
              <Notice tone="danger" role="alert" data-testid="quote-error" className="mt-4">
                {error}
              </Notice>
            ) : null}

            <Stage className="mt-4">
              {offer.price === null ? (
                <div data-testid="custom-quote-panel" className="rounded-panel bg-surface p-4 shadow-panel sm:p-6">
                  <p className="font-medium">{offer.title}</p>
                  <p className="mt-2 max-w-measure text-muted">
                    {seller.name} publishes no price for this offer, so XVOIS does not make one up. Ask the seller.
                  </p>
                  {offer.sourceUrl ? (
                    <a href={offer.sourceUrl} className={buttonVariants({ variant: "secondary", className: "mt-6" })}>
                      Open the {seller.name} page
                    </a>
                  ) : null}
                </div>
              ) : quote ? (
                <QuoteSlip
                  title={<p className="font-medium">{offer.title}</p>}
                  seller={seller.domain}
                  status={
                    <Badge data-testid="quote-status" role="status" variant={status.tone}>
                      {status.icon}
                      {status.label}
                    </Badge>
                  }
                  total={
                    <p data-testid="quote-total" className="display text-figure">
                      {formatMoney(quote.totals.total)}
                    </p>
                  }
                  totalNote={
                    expired ? (
                      "This quote has expired."
                    ) : (
                      <>
                        {quote.priceBasis === "indicative" ? "Estimated total" : "Quoted total"}
                        {offer.billing ? `, ${offer.billing}` : ""}. Valid for{" "}
                        <span data-testid="quote-countdown">{formatCountdown(Date.parse(quote.validUntil) - now)}</span>
                      </>
                    )
                  }
                  signature={quote.signature.value}
                  tone={status.tone}
                  signatureNote={
                    "reason" in check ? (
                      <Notice tone={check.status === "invalid" ? "danger" : "attention"} data-testid="quote-reason">
                        {check.reason}
                      </Notice>
                    ) : check.status === "verified" ? (
                      keyMode === "xvois" ? (
                        `Your browser verified the quote with the key ${seller.domain} authorized XVOIS to publish.`
                      ) : (
                        `Signed by ${seller.domain}. Your browser checked the key published on the seller’s website.`
                      )
                    ) : (
                      `Reading the verification key from ${keyMode === "xvois" ? "XVOIS" : seller.domain}.`
                    )
                  }
                >
                  {quote.lineItems.length > 1 ? (
                    <dl className="divide-y border-y">
                      {quote.lineItems.map((line) => (
                        <div key={line.id} className="flex justify-between gap-4 py-2">
                          <dt>{line.label}</dt>
                          <dd className="tabular-nums">{formatMoney(line.amount)}</dd>
                        </div>
                      ))}
                    </dl>
                  ) : null}

                  {quote.priceBasis === "indicative" ? (
                    <div data-testid="quote-basis" className="max-w-measure">
                      <h3 className="font-medium">The final total can be different</h3>
                      <ul className="mt-1 list-disc space-y-1 pl-4 text-muted">
                        {quote.basisReasons.map((reason) => (
                          <li key={reason}>{reason}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  {agreed ? (
                    <Notice tone="success" data-testid="agreement">
                      <p className="font-medium">
                        {quote.priceBasis === "indicative" ? "Estimate recorded." : "Price agreed."} Both signatures are valid.
                      </p>
                      <p>This is a record of the price only. Nothing was ordered or charged.</p>
                    </Notice>
                  ) : check.status === "expired" ? (
                    <Button onClick={() => void requestQuote()}>Get a new quote</Button>
                  ) : check.status === "unchecked" ? (
                    <div className="flex flex-wrap gap-2">
                      <Button data-testid="agree" disabled>
                        Agree to this price
                      </Button>
                      <Button variant="secondary" onClick={() => void requestQuote()}>
                        Request a fresh quote
                      </Button>
                    </div>
                  ) : (
                    <div className="max-w-measure space-y-4">
                      <Field
                        id="limit"
                        label={`Spending limit in ${currency === "IDR" ? "rupiah" : currency} (optional)`}
                        inputMode="decimal"
                        placeholder={limitExample(currency)}
                        value={limitText}
                        error={limit === "invalid" ? `Enter an amount such as ${limitExample(currency)}.` : null}
                        help="Your browser signs this limit. XVOIS refuses any price above it."
                        onChange={(event) => setLimitText(event.target.value)}
                      />
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                        <Button
                          data-testid="agree"
                          disabled={check.status !== "verified" || limit === "invalid" || busy !== null}
                          onClick={() => void agree()}
                        >
                          {busy === "agree"
                            ? "Signing"
                            : quote.priceBasis === "indicative"
                              ? "Record this estimate"
                              : "Agree to this price"}
                        </Button>
                        <p className="text-note text-muted">This is not an order. Nothing is charged.</p>
                      </div>
                    </div>
                  )}
                </QuoteSlip>
              ) : (
                <QuoteSlip
                  title={<p className="font-medium">{offer.title}</p>}
                  seller={seller.domain}
                  status={<Badge>Not signed</Badge>}
                  total={<p className="display text-figure text-muted">{offer.price}</p>}
                  totalNote={`${["Listed price", offer.billing].filter(Boolean).join(", ")}. ${offer.tax}.`}
                  tone="neutral"
                  signatureNote=""
                >
                  {canQuote ? (
                    <div className="fixed inset-x-0 bottom-0 z-20 flex items-center justify-between gap-3 border-t bg-surface px-4 py-3 shadow-panel sm:static sm:border-0 sm:p-0 sm:shadow-none">
                      <span data-testid="mobile-quote-price" className="min-w-0 text-note break-words sm:hidden">
                        <span className="block font-medium">{offer.title}</span>
                        {offer.price} {offer.billing}
                      </span>
                      <Button data-testid="get-quote" onClick={() => void requestQuote()} disabled={busy === "quote"}>
                        {busy === "quote" ? "Preparing the quote" : "Get a signed quote"}
                      </Button>
                    </div>
                  ) : (
                    <Notice tone="attention" data-testid="no-quotes">
                      {seller.name} cannot sign quotes right now. Ask the seller about this price.
                    </Notice>
                  )}
                </QuoteSlip>
              )}
            </Stage>

            {/* Not next to a price that failed its check. */}
            {sellerLink && !invalidQuote ? (
              <div className="mt-6">
                <BuyButton domain={seller.domain} to={sellerLink} offer={offer.title} variant={agreed ? "default" : "secondary"} />
                <p className="mt-2 text-note text-muted">{BUY_NOTE}</p>
              </div>
            ) : website ? (
              <div className="mt-6">
                <a href={website} className={buttonVariants({ variant: "secondary" })}>
                  Visit {seller.name}
                </a>
                <p className="mt-2 text-note text-muted">Check the final price and availability with the seller.</p>
              </div>
            ) : null}

            {offer.price !== null && !invalidQuote ? (
              <p className="mt-2 text-note">
                <a className={LINE_LINK} href={demoPaymentPath(seller.domain, offer.id)}>
                  Try demo checkout
                </a>
                <span className="text-muted"> · No charge</span>
              </p>
            ) : null}

            {quote && sellerKey ? (
              <details className="mt-8">
                <summary className="min-h-11 cursor-pointer py-2 font-medium">Try to break it</summary>
                <p className="mt-1 max-w-measure text-muted">
                  Change the total after it was signed. The check fails, because the signature covers every field.
                </p>
                <Button
                  data-testid="tamper"
                  variant="secondary"
                  className="mt-4"
                  onClick={() => {
                    if (changed) {
                      setCheck({ status: "checking" });
                      setQuote(original);
                    } else changePrice();
                  }}
                >
                  {changed ? "Restore the signed quote" : `Add ${formatMoney({ amount: 1, currency })} to the total`}
                </Button>
                <p className="mt-6 text-note break-all text-muted">
                  Quote {quote.quoteId}, key {quote.signature.keyId}
                </p>
              </details>
            ) : null}
          </section>
        ) : null}
      </Split>
    </ToolPage>
  );
}
