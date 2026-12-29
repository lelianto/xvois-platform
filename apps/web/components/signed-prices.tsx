"use client";

import { BadgeCheck, Check } from "lucide-react";
import { useEffect, useState } from "react";
import { Section } from "@/components/page-container";
import { QuoteSlip } from "@/components/quote-slip";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { BILLING } from "@/lib/agent/offers";
import { formatMoney } from "@/lib/quote-check";
import { quotePath } from "@/lib/quote-path";
import type { FoundAgent, SearchBudget } from "@/lib/seller-search";
import { askSignedPrice, type SignedPrice } from "@/lib/signed-price";
import { plainText } from "@/lib/sites-client";
import { cn } from "@/lib/utils";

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
export function SignedPrices({ agents, budget }: { agents: readonly FoundAgent[]; budget: SearchBudget }) {
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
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

  if (!asked.length) return null;
  const done = asked.every((offer) => answers[keyOf(offer)]);
  const best = !done
    ? undefined
    : asked
        .flatMap((offer) => {
          const answer = answers[keyOf(offer)];
          return answer && !("failed" in answer) && answer.check.status === "verified" && inBudget(answer, budget)
            ? [{ offer, answer }]
            : [];
        })
        .sort((a, b) => a.answer.quote.totals.total.amount - b.answer.quote.totals.total.amount)[0];

  const wordOf = (offer: Asked): { text: string; good?: boolean } => {
    const answer = answers[keyOf(offer)];
    if (!answer) return { text: "Asking..." };
    if ("failed" in answer) return { text: "No answer" };
    if (!inBudget(answer, budget)) return { text: "Over budget" };
    if (answer.check.status === "invalid") return { text: "Wrong signature" };
    if (answer.check.status !== "verified") return { text: "Not verified" };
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
      id="signed-title"
      className="mt-4 sm:mt-6"
      title="Signed prices"
      description={`Each seller signs its price now, and your browser checks the signature. Your limit is ${formatMoney(budget)} ${BILLING[budget.billingUnit]}, tax included where the seller names it.`}
    >
      <p role="status" className="sr-only">
        {!done ? "Asking the sellers" : best ? `Best fit: ${best.offer.title} from ${best.offer.seller}` : "No signed price fits"}
      </p>
      <ul className="divide-y border-y">
        {asked.map((offer) => {
          const answer = answers[keyOf(offer)];
          const { text, good } = wordOf(offer);
          return (
            <li
              key={keyOf(offer)}
              aria-busy={!answer}
              className={cn(
                "grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 py-3",
                offer === best?.offer && "-mx-3 rounded-control bg-teal-tint px-3",
              )}
            >
              <span className="min-w-0 font-medium break-words">{offer.title}</span>
              <span className="text-right tabular-nums">
                {answer && !("failed" in answer) ? formatMoney(answer.quote.totals.total) : null}
              </span>
              <span className="min-w-0 text-note break-words text-muted">{offer.domain}</span>
              <span className={cn("flex items-center justify-end gap-1 text-note", good ? "text-teal-ink" : "text-muted")}>
                {good ? <Check aria-hidden="true" className="size-4" /> : null}
                {text}
              </span>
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
      {best ? (
        <div className="mt-6">
          <QuoteSlip
            title={<h3 className="font-medium">{best.offer.title}</h3>}
            seller={best.offer.domain}
            status={
              <Badge variant="success">
                <BadgeCheck aria-hidden="true" className="size-4" />
                Verified
              </Badge>
            }
            total={<p className="display text-figure">{formatMoney(best.answer.quote.totals.total)}</p>}
            totalNote={`${best.answer.quote.priceBasis === "indicative" ? "Estimated total" : "Quoted total"}, ${BILLING[budget.billingUnit]}. Valid until ${TIME.format(new Date(best.answer.quote.validUntil))}`}
            signature={best.answer.quote.signature.value}
            tone="success"
            signatureNote={
              best.answer.from === "xvois"
                ? `Your browser checked the signature with the key that ${best.offer.domain} authorized XVOIS to publish.`
                : `Your browser checked the signature with the key that XVOIS read from ${best.offer.domain}.`
            }
          >
            {/* A new document, like every link to a quote: see quotePath. */}
            <a href={quotePath(best.offer.domain, best.offer.offerId)} className={buttonVariants()}>
              Continue with {best.offer.seller}
            </a>
          </QuoteSlip>
        </div>
      ) : done ? (
        <p className="mt-4">No price that your browser could verify fits your limit. The listed prices are below.</p>
      ) : null}
    </Section>
  );
}
