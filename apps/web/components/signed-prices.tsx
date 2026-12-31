"use client";

import { ArrowRight } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Section } from "@/components/page-container";
import { Badge } from "@/components/ui/badge";
import { buttonVariants, LINE_LINK } from "@/components/ui/button";
import { VoisCheckout } from "@/components/vois-checkout";
import { BILLING } from "@/lib/agent/offers";
import { formatMoney } from "@/lib/quote-check";
import { agentPath, quotePath } from "@/lib/quote-path";
import type { FoundAgent, SearchBudget } from "@/lib/seller-search";
import { askSignedPrice, type SignedPrice } from "@/lib/signed-price";
import { plainText } from "@/lib/sites-client";
import { cn } from "@/lib/utils";
import type { UcpPartnerOffer } from "@/lib/ucp-checkout";
import styles from "./signed-prices.module.css";

/** Every price is one request to a seller, so a search asks for a few only. */
const MAX_ASKED = 6;
const TIME = new Intl.DateTimeFormat("en-GB", { timeStyle: "short" });

type Asked = { domain: string; seller: string; offerId: string; title: string };
type Answer = SignedPrice | { failed: true };

const keyOf = ({ domain, offerId }: Asked) => `${domain} ${offerId}`;

/** The offers that a search asks a signed price for: the first of every seller, then the second of every seller. */
export function offersToAsk(agents: readonly FoundAgent[]): Asked[] {
  return agents
    .flatMap(({ domain, name, offers }) =>
      offers.flatMap(({ title, quoteOfferId }, rank) =>
        quoteOfferId ? [{ domain, seller: plainText(name), offerId: quoteOfferId, title: plainText(title), rank }] : [],
      ),
    )
    .sort((a, b) => a.rank - b.rank)
    .slice(0, MAX_ASKED)
    .map(({ rank: _, ...asked }) => asked);
}

const inBudget = ({ quote }: SignedPrice, budget: SearchBudget) =>
  quote.totals.total.currency === budget.currency && quote.totals.total.amount <= budget.amount;

/** Asks the sellers for a signed price, checks each signature here, and shows the lowest total within the budget. */
export function SignedPrices({
  agents,
  budget,
  onLowest,
  ucpOffers = [],
  onCheckout,
}: {
  agents: readonly FoundAgent[];
  budget: SearchBudget;
  onLowest?: (amount?: number) => void;
  ucpOffers?: readonly UcpPartnerOffer[];
  onCheckout?: () => void;
}) {
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const titleId = useId();
  const asked = offersToAsk(agents);

  useEffect(() => {
    const controller = new AbortController();
    setAnswers({});
    for (const offer of offersToAsk(agents)) {
      askSignedPrice(offer.domain, offer.offerId, controller.signal)
        .catch(() => ({ failed: true }) as const)
        .then((answer) => {
          if (!controller.signal.aborted) setAnswers((earlier) => ({ ...earlier, [keyOf(offer)]: answer }));
        });
    }
    return () => controller.abort();
  }, [agents]);

  const done = asked.every((offer) => answers[keyOf(offer)]);
  const fits = done
    ? asked
        .flatMap((offer) => {
          const answer = answers[keyOf(offer)];
          return answer && !("failed" in answer) && answer.check.status === "verified" && inBudget(answer, budget)
            ? [{ offer, answer }]
            : [];
        })
        .sort((a, b) => a.answer.quote.totals.total.amount - b.answer.quote.totals.total.amount)
    : [];
  // Prefer a known total. An estimate can be the best estimate, but is never a guaranteed fit.
  const best = fits.find(({ answer }) => answer.quote.priceBasis === "firm") ?? fits[0];
  const lowest = fits[0]?.answer.quote.totals.total.amount;
  useEffect(() => onLowest?.(lowest), [lowest, onLowest]);

  if (!asked.length) return null;

  const wordOf = (offer: Asked): { text: string; good?: boolean } => {
    const answer = answers[keyOf(offer)];
    if (!answer) return { text: "Requesting quote…" };
    if ("failed" in answer) return { text: "No answer" };
    if (answer.check.status === "invalid") return { text: "Wrong signature" };
    if (answer.check.status !== "verified") return { text: "Not verified" };
    if (!inBudget(answer, budget)) return { text: "Over budget" };
    if (answer.quote.priceBasis === "indicative")
      return { text: offer === best?.offer ? "Lowest verified estimate" : "Estimate within limit" };
    return offer === best?.offer ? { text: "Best fit", good: true } : { text: "Fits", good: true };
  };
  const unproven = [
    ...new Set(
      asked.flatMap((offer) => {
        const answer = answers[keyOf(offer)];
        return answer && !("failed" in answer) && answer.check.status === "unchecked" && answer.check.missing ? [offer.domain] : [];
      }),
    ),
  ];

  return (
    <Section
      id={titleId}
      className="mt-4 sm:mt-6"
      stacked
      title="Signed prices"
      description={`Your limit is ${formatMoney(budget)} ${BILLING[budget.billingUnit]}. A verified estimate can still change when the seller adds fees or tax.`}
    >
      <p role="status" className="sr-only">
        {!done
          ? "Asking the sellers"
          : best
            ? `${wordOf(best.offer).text}: ${best.offer.title} from ${best.offer.seller}`
            : "No signed price fits"}
      </p>
      <ul className="mt-4 grid gap-4 sm:grid-cols-2">
        {asked.map((offer) => {
          const answer = answers[keyOf(offer)];
          const { text, good } = wordOf(offer);
          const price = answer && !("failed" in answer) ? answer : undefined;
          const verified = price?.check.status === "verified";
          const supportsCheckout = ucpOffers.some(({ seller, offer: id }) => seller === offer.domain && id === offer.offerId);
          return (
            <li
              key={keyOf(offer)}
              aria-busy={!answer}
              className={cn(
                styles.card,
                "flex min-w-0 flex-col gap-4 rounded-panel border bg-surface p-4 sm:p-6",
                offer === best?.offer && "border-teal bg-teal-tint",
              )}
            >
              <div>
                <a href={agentPath(offer.domain)} className={cn(LINE_LINK, "text-note break-words")}>
                  {offer.seller}
                </a>
                <h3 className="text-heading break-words">{offer.title}</h3>
                <p className="text-note break-all text-muted">{offer.domain}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2" key={text}>
                <Badge className={styles.status} variant={good ? "success" : "neutral"}>
                  {text}
                </Badge>
                {verified ? <Badge variant="success">Verified</Badge> : null}
              </div>
              {price ? (
                <div>
                  <p className="display text-title tabular-nums">{formatMoney(price.quote.totals.total)}</p>
                  <p className="text-note text-muted">
                    {price.quote.priceBasis === "indicative" ? "Estimated total" : "Quoted total"} · {BILLING[budget.billingUnit]}
                  </p>
                </div>
              ) : null}
              {verified ? (
                <div className="mt-auto space-y-2">
                  <p className="text-note text-muted">Valid until {TIME.format(new Date(price.quote.validUntil))}</p>
                  {inBudget(price, budget) ? (
                    supportsCheckout ? (
                      <VoisCheckout
                        key={price.quote.quoteId}
                        seller={offer.seller}
                        domain={offer.domain}
                        offerId={offer.offerId}
                        quote={price.quote}
                        onStart={onCheckout}
                      />
                    ) : (
                      <a
                        href={quotePath(offer.domain, offer.offerId)}
                        aria-label={`Continue with ${offer.seller} for ${offer.title}`}
                        className={cn(
                          buttonVariants({ variant: offer === best?.offer ? "default" : "secondary" }),
                          "h-auto min-h-11 w-full min-w-0 py-2 break-words whitespace-normal",
                        )}
                      >
                        Continue with {offer.seller}
                        <ArrowRight className="size-4 shrink-0" aria-hidden="true" />
                      </a>
                    )
                  ) : null}
                </div>
              ) : answer ? (
                <a href={quotePath(offer.domain, offer.offerId)} className={cn(LINE_LINK, "mt-auto")}>
                  Open quote for {offer.title}
                </a>
              ) : null}
            </li>
          );
        })}
      </ul>
      {unproven.length ? (
        <p className="mt-3 text-note text-muted">
          Not verified: {unproven.join(", ")} {unproven.length === 1 ? "has not put its" : "have not put their"} key on{" "}
          {unproven.length === 1 ? "its" : "their"} website, so nobody can check the signature.
        </p>
      ) : null}
      {done && !best ? <p className="mt-4">No price that your browser could verify fits your limit. The listed prices are below.</p> : null}
    </Section>
  );
}
