import type { DealOffer } from "@xvois/onboarding/contract";
import { CheckCircle2 } from "lucide-react";
import { Section, Stage } from "@/components/page-container";
import { ToolPage } from "@/components/tool-page";
import { PriceRequest } from "@/components/deals/price-request";
import { AskAgent, ReportAgent } from "@/components/sites/agent-actions";
import { BuyButton } from "@/components/sites/buy-button";
import { SourceLink } from "@/components/sites/parts";
import { buttonVariants } from "@/components/ui/button";
import { BUY_NOTE } from "@/lib/buy-link";
import { quotePath } from "@/lib/quote-path";
import { plainText } from "@/lib/sites-client";
import { formatDate } from "@/lib/utils";

/** What everybody may know about a live agent. Made on the server from approved content only. */
export interface PublicAgent {
  domain: string;
  name: string;
  voiceEnabled?: boolean;
  /** Only while XVOIS has a valid proof. */
  provenSince?: string;
  website?: string;
  /** Without a source, the owner gave the price and it is not on the website. */
  offers: Array<{
    id: string;
    title: string;
    description?: string;
    price: string;
    sourceUrl?: string;
    ownerNote?: string;
    buyUrl?: string;
    quotable?: boolean;
  }>;
  /** Where buyers go on, for prices without an address of their own. */
  buyUrl?: string;
  /** True when it has a price and can sign it. */
  canQuote: boolean;
  /** Prices that a buyer can ask a deal for. */
  deals?: DealOffer[];
  /** What the owner added and the website does not say. */
  facts: string[];
  pages: Array<{ url: string; title: string }>;
}

export function AgentView({ agent }: { agent: PublicAgent }) {
  const { domain, offers, pages, facts } = agent;
  const name = plainText(agent.name);
  const lookAlike = domain.split(".").some((label) => label.startsWith("xn--"));
  const first = offers[0]?.title;

  return (
    <ToolPage
      title={`Ask ${name}`}
      lead={
        <>
          This agent answers for <span className="font-medium break-words text-ink">{domain}</span>, from what its owner approved.
        </>
      }
    >
      <div className="mx-auto mt-6 max-w-measure text-center">
        {agent.provenSince ? (
          <p className="flex items-center justify-center gap-2 font-medium text-teal-ink">
            <CheckCircle2 className="size-4 shrink-0 text-teal" aria-hidden="true" />
            Domain proven since {formatDate(agent.provenSince)}
          </p>
        ) : (
          <p className="text-muted">XVOIS has no current proof of who controls this domain.</p>
        )}
        <p className="mt-1 text-note text-muted">
          {agent.provenSince
            ? "The owner controls this domain. XVOIS did not check the business itself."
            : "Check a price with the seller before you rely on it."}
        </p>
        {lookAlike ? (
          <p className="mt-2 font-medium text-copper">
            This name uses letters that can look like other letters. Check that it is the website you mean.
          </p>
        ) : null}
      </div>

      <Stage className="mx-auto mt-8 max-w-bar">
        <section aria-labelledby="ask-title" className="rounded-panel bg-surface p-4 shadow-panel sm:p-6">
          <h2 id="ask-title" className="mb-4 text-heading">
            Ask a question
          </h2>
          <AskAgent
            domain={domain}
            quoteOffers={agent.canQuote ? offers.filter(({ quotable }) => quotable).map(({ id }) => id) : []}
            voiceEnabled={agent.voiceEnabled}
            examples={[first ? `How much is ${plainText(first)}?` : "What do you offer?"]}
          />
        </section>
      </Stage>

      {agent.deals?.length ? (
        <Section
          id="agent-deals"
          title="Get a price for your team"
          description="A larger quantity or a year in advance can cost less. You see the price before you say who you are."
        >
          <PriceRequest domain={domain} seller={name} offers={agent.deals} />
        </Section>
      ) : null}

      <Section id="agent-prices" title="Prices" description="Approved by the owner, with the place each one comes from.">
        {offers.length === 0 ? (
          <p className="text-muted">The owner has approved no prices.</p>
        ) : (
          <ul className="divide-y border-y">
            {offers.map((offer) => (
              <li key={offer.id} className="py-3">
                <p className="flex flex-wrap justify-between gap-x-4">
                  <span className="min-w-0 font-medium break-words">{plainText(offer.title)}</span>
                  <span className="min-w-0 break-words">{plainText(offer.price)}</span>
                </p>
                {offer.description ? <p className="mt-1 text-note break-words text-muted">{plainText(offer.description)}</p> : null}
                <p className="mt-1 text-note text-muted">
                  {offer.sourceUrl ? <SourceLink url={offer.sourceUrl} /> : "According to the owner, not on the website"}
                  {offer.ownerNote ? <span className="block">According to the owner: {plainText(offer.ownerNote)}</span> : null}
                </p>
                {offer.buyUrl ? (
                  <div className="mt-2">
                    <BuyButton domain={domain} to={offer.buyUrl} offer={plainText(offer.title)} variant="secondary" />
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {agent.buyUrl || agent.canQuote || agent.website ? (
          <div className="mt-6 flex flex-wrap gap-2">
            <BuyButton domain={domain} to={agent.buyUrl} />
            {!agent.buyUrl && agent.website ? (
              <a href={agent.website} className={buttonVariants({ variant: "secondary" })}>
                Visit {name}
              </a>
            ) : null}
            {agent.canQuote ? (
              // Not a Link: see quotePath.
              <a href={quotePath(domain)} className={buttonVariants({ variant: "secondary" })}>
                Get a signed quote
              </a>
            ) : null}
          </div>
        ) : null}
        {agent.buyUrl || offers.some((offer) => offer.buyUrl) ? <p className="mt-2 text-note text-muted">{BUY_NOTE}</p> : null}
      </Section>

      <Section id="agent-pages" title="What it knows" description="Pages of the website that it may quote.">
        {pages.length === 0 ? (
          <p className="text-muted">It may quote no page of the website.</p>
        ) : (
          <ul className="divide-y border-y">
            {pages.map((page) => (
              <li key={page.url} className="py-3">
                <p className="font-medium break-words">{plainText(page.title) || "Page without a title"}</p>
                <p className="mt-1 text-note text-muted">
                  <SourceLink url={page.url} />
                </p>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {facts.length > 0 ? (
        <Section id="agent-facts" title="According to the owner" description="The owner added this. It is not on the website.">
          <ul className="divide-y border-y">
            {facts.map((fact) => (
              <li key={fact} className="py-3 break-words">
                {plainText(fact)}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      <Section id="report-title" title="Something wrong?">
        <ReportAgent domain={domain} />
      </Section>
    </ToolPage>
  );
}
