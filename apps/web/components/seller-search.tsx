"use client";

import type { Glance } from "@xvois/onboarding/contract";
import Link from "next/link";
import { type FormEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Section } from "@/components/page-container";
import { SearchVoice } from "@/components/search-voice";
import { messageOf, Problem, SourceLink } from "@/components/sites/parts";
import { SignedPrices } from "@/components/signed-prices";
import { ToolPage } from "@/components/tool-page";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants, LINE_LINK, TEXT_LINK } from "@/components/ui/button";
import { Choices } from "@/components/ui/choices";
import { Field } from "@/components/ui/field";
import { Fold } from "@/components/ui/fold";
import { BILLING, minorUnitDigits } from "@/lib/agent/offers";
import { formatMoney } from "@/lib/quote-check";
import { limitExample } from "@/lib/quote-desk";
import { agentPath, quotePath } from "@/lib/quote-path";
import { searchAmount, searchTranscript, type SearchVoiceLanguage } from "@/lib/search-transcript";
import {
  type FoundAgent,
  glanceAt,
  type OtherWebsite,
  SEARCH_CURRENCIES,
  SEARCH_UNITS,
  type SearchBudget,
  type SearchResult,
  searchPath,
  searchSellers,
  siteAddress,
  type WebState,
} from "@/lib/seller-search";
import { plainText, reportAgent, SitesError, webAddress } from "@/lib/sites-client";
import { cn } from "@/lib/utils";

/** Websites that are read at the same time. */
const AT_ONCE = 2;
const TIME = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeStyle: "short" });
const CURRENCIES = new Intl.ListFormat("en", { type: "disjunction" });

export function SellerSearch({ initial = "" }: { initial?: string }) {
  const [text, setText] = useState(initial);
  const [textError, setTextError] = useState<string | null>(null);
  const [limit, setLimit] = useState("");
  const [currency, setCurrency] = useState<SearchBudget["currency"]>("USD");
  const [voiceLanguage, setVoiceLanguage] = useState<SearchVoiceLanguage>("en-US");
  const [billingUnit, setBillingUnit] = useState<SearchBudget["billingUnit"]>("once");
  const [budgetError, setBudgetError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [found, setFound] = useState<{ result: SearchResult; budget: SearchBudget | undefined } | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const limitField = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const running = useRef<AbortController | null>(null);

  const search = useCallback(async (wanted: string, budget?: SearchBudget) => {
    running.current?.abort();
    const controller = new AbortController();
    running.current = controller;
    setProblem(null);
    setSearching(true);
    setFound(null);
    try {
      const result = await searchSellers(wanted, controller.signal, budget);
      if (controller.signal.aborted) return;
      setFound({ result, budget });
      setSearching(false);
      window.requestAnimationFrame(() => {
        heading.current?.focus({ preventScroll: true });
        heading.current?.scrollIntoView?.({ block: "start" });
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      setProblem(messageOf(error));
      setSearching(false);
    }
  }, []);

  useEffect(() => {
    // A link can lead to a website. A need in a link waits for the button, because every search uses up a part of a daily limit.
    if (siteAddress(initial)) void search(initial.trim());
    return () => running.current?.abort();
  }, [initial, search]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (searching) return;
    const draft = searchTranscript(text, currency);
    if (!draft.text) {
      setTextError("Say what you need, or enter the address of a website.");
      field.current?.focus();
      return;
    }
    const entered = searchAmount(limit, currency);
    if (!draft.budget && entered === "invalid") {
      setBudgetError(`Enter an amount such as ${limitExample(currency)}.`);
      limitField.current?.focus();
      return;
    }
    const budget = draft.budget ?? (entered && entered !== "invalid" ? { ...entered, billingUnit } : undefined);
    if (draft.budget) {
      setText(draft.text);
      showBudget(draft.budget);
    } else if (budget) {
      setCurrency(budget.currency);
    }
    window.history.replaceState(null, "", searchPath(draft.text));
    void search(draft.text, budget);
  }

  function showBudget(budget: SearchBudget) {
    const digits = minorUnitDigits(budget.currency);
    setLimit((budget.amount / 10 ** digits).toFixed(digits));
    setCurrency(budget.currency);
    setBillingUnit(budget.billingUnit);
    setBudgetError(null);
  }

  function fillFromVoice(transcript: string) {
    const spoken = searchTranscript(transcript, currency);
    setText(spoken.text.slice(0, 300));
    setTextError(null);
    if (spoken.budget) showBudget(spoken.budget);
    field.current?.focus();
  }

  return (
    <ToolPage
      title="Find a seller"
      lead="Say what you need, or enter the address of a website. You see who has an agent, and the public prices of other websites."
    >
      <form noValidate onSubmit={submit} className="mx-auto mt-8 max-w-measure space-y-4">
        {problem ? <Problem>{problem}</Problem> : null}
        <Field
          ref={field}
          id="need"
          // Before the scripts have loaded, the browser itself then opens the address with these words.
          name="q"
          label="What do you need?"
          autoComplete="off"
          enterKeyHint="search"
          maxLength={300}
          placeholder="Payroll software, or shop.com"
          value={text}
          error={textError}
          help="Leave out names and other private details. XVOIS may send your words to a search service."
          onChange={(event) => {
            setText(event.target.value);
            setTextError(null);
          }}
        />
        <SearchVoice onTranscript={fillFromVoice} disabled={searching} language={voiceLanguage} />
        <Field
          ref={limitField}
          id="search-budget"
          label="Maximum listed price (optional)"
          inputMode="decimal"
          maxLength={24}
          placeholder={limitExample(currency)}
          value={limit}
          error={budgetError}
          help={`${currency} · ${BILLING[billingUnit]}. Applies to listed prices before separately charged tax and fees.`}
          onChange={(event) => {
            const value = event.target.value;
            const entered = searchAmount(value, currency);
            setLimit(value);
            if (entered && entered !== "invalid") setCurrency(entered.currency);
            setBudgetError(null);
          }}
        />
        <Fold summary="Currency, billing and voice settings">
          <div className="space-y-4 py-2">
            <Choices
              legend="Currency"
              name="budget-currency"
              value={currency}
              options={SEARCH_CURRENCIES.map((code) => ({ value: code, label: code }))}
              onChange={(code) => {
                setCurrency(code);
                setLimit("");
                setBudgetError(null);
              }}
            />
            <Choices
              legend="Billing unit"
              name="budget-unit"
              value={billingUnit}
              options={SEARCH_UNITS.map((unit) => ({ value: unit, label: BILLING[unit]! }))}
              onChange={setBillingUnit}
            />
            <Choices
              legend="Voice language"
              name="voice-language"
              value={voiceLanguage}
              options={[
                { value: "en-US", label: "English" },
                { value: "id-ID", label: "Indonesian" },
              ]}
              onChange={setVoiceLanguage}
            />
          </div>
        </Fold>
        <Button type="submit" disabled={searching}>
          {searching ? "Searching" : "Search"}
        </Button>
      </form>
      <p role="status" className={searching ? "mt-8 text-center text-muted" : "sr-only"}>
        {searching ? "Searching..." : ""}
      </p>
      {found ? <Results {...found} heading={heading} /> : null}
      <YourWebsite />
    </ToolPage>
  );
}

const WEB_TEXT: Record<Exclude<WebState, "searched">, string> = {
  off: "XVOIS cannot search other websites right now. Enter the address of a website to see its prices.",
  limited: "XVOIS has reached its limit of web searches for now. Try again later, or enter the address of a website.",
  failed: "The web search does not answer right now. Try again in a minute, or enter the address of a website.",
};

function Results(props: { result: SearchResult; budget: SearchBudget | undefined; heading: React.RefObject<HTMLHeadingElement | null> }) {
  const { result, heading, budget } = props;
  // The same list for every render, so the sellers are asked once.
  const one = useMemo(() => (result.kind === "address" && result.agent ? [result.agent] : []), [result]);
  const title = (words: ReactNode) => (
    <h2 ref={heading} tabIndex={-1} className="mt-12 scroll-mt-24 text-heading break-words outline-none">
      {words}
    </h2>
  );

  if (result.kind === "address") {
    const { host, agent, websites } = result;
    if (agent) {
      return (
        <>
          {title(budget && !agent.offers.length ? `No listed prices within your limit at ${host}` : `${host} has an agent`)}
          {budget ? <SignedPrices agents={one} budget={budget} /> : null}
          <Agents agents={[agent]} budget={budget} />
        </>
      );
    }
    return (
      <>
        {title(`${host} has no agent on XVOIS yet`)}
        {websites.length > 0 ? (
          <Websites title="The website" websites={websites} budget={budget} compact />
        ) : (
          <p className="mt-4 text-center text-muted">XVOIS does not show this website.</p>
        )}
      </>
    );
  }

  const { agents, websites, articles, web, otherCurrencies } = result;
  const count = agents.length + websites.length;
  const emptyTitle = budget ? "No listed prices within your limit" : "No sellers found";
  return (
    <>
      {title(count === 0 ? emptyTitle : `${count} ${count === 1 ? "seller" : "sellers"} found`)}
      {budget && !agents.length ? (
        <p className="mt-2 text-muted">
          {otherCurrencies?.length
            ? `Matching sellers list prices in ${CURRENCIES.format(otherCurrencies)}. Change the budget currency to see those options.`
            : websites.length
              ? "Check prices against your budget on the seller websites below."
              : "Try a different budget, billing unit or search phrase."}
        </p>
      ) : count === 0 && web === "searched" ? (
        <p className="mt-2 text-muted">Try describing what you need in other words.</p>
      ) : null}
      {budget && agents.length > 0 ? <SignedPrices agents={agents} budget={budget} /> : null}
      {agents.length > 0 ? <Agents agents={agents} budget={budget} /> : null}
      {websites.length > 0 ? <Websites title="Other websites" websites={websites} budget={budget} compact={agents.length === 0} /> : null}
      {web !== "searched" ? <p className="mx-auto mt-8 max-w-measure text-center text-muted">{WEB_TEXT[web]}</p> : null}
      {articles.length > 0 ? (
        <Section id="articles-title" title="Articles about it" description="These pages write about sellers. XVOIS did not check them.">
          <ul className="divide-y border-y">
            {articles.map(({ host, url, title: name }) => (
              <li key={host} className="py-3">
                <OutsideLink url={url} className={cn(TEXT_LINK, "inline-flex min-h-11 items-center break-words")}>
                  {plainText(name) || host}
                </OutsideLink>
                <p className="text-note break-words text-muted">{host}</p>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </>
  );
}

function Agents({ agents, budget }: { agents: FoundAgent[]; budget?: SearchBudget | undefined }) {
  return (
    <Section
      id="agents-title"
      className="mt-4 sm:mt-6"
      title={budget ? "Listed prices within your limit" : "With an agent"}
      description={
        budget
          ? `Up to ${formatMoney(budget)} ${BILLING[budget.billingUnit]}. Check the signed total for tax, fees and current terms.`
          : "Ask these sellers right away. Their owners approved these prices."
      }
    >
      <ul className="divide-y border-y">
        {agents.map(({ domain, name, offers, otherCurrencies }) => (
          <li key={domain} className="py-6">
            <h3 className="font-medium break-words">{plainText(name)}</h3>
            <p className="text-note break-words text-muted">{domain}</p>
            {offers.length ? <Prices offers={offers} domain={domain} /> : null}
            {!offers.length && budget ? (
              <p className="mt-3 text-muted">
                {otherCurrencies?.length
                  ? `This seller lists prices in ${CURRENCIES.format(otherCurrencies)}. Change the budget currency to see those prices.`
                  : "This seller has no listed price matching your limit."}
              </p>
            ) : null}
            {/* A new document, like every link to an agent: see quotePath. */}
            <a href={agentPath(domain)} className={cn(buttonVariants({ size: "sm" }), "mt-4")}>
              Ask {plainText(name)}
            </a>
          </li>
        ))}
      </ul>
    </Section>
  );
}

type Reading = Glance | { problem: string };

const NOT_READ: Record<string, string> = {
  BLOCKED_BY_ROBOTS: "This website asks programs not to read its prices.",
  BLOCKED_BY_WEBSITE: "This website does not let programs read its prices.",
  RATE_LIMITED: "XVOIS cannot read more websites right now.",
};
const notRead = (error: unknown) =>
  (error instanceof SitesError && NOT_READ[error.code]) || "XVOIS could not read this website. It may still work in your browser.";

/** The prices come in one by one, because reading a website takes some seconds. */
function Websites({
  title,
  websites,
  budget,
  compact,
}: {
  title: string;
  websites: OtherWebsite[];
  budget?: SearchBudget | undefined;
  compact?: boolean;
}) {
  const [read, setRead] = useState<Record<string, Reading>>({});
  useEffect(() => {
    const controller = new AbortController();
    const waiting = [...websites];
    async function work() {
      for (let next = waiting.shift(); next; next = waiting.shift()) {
        const { host, url } = next;
        const reading = await glanceAt(url, controller.signal).catch((error: unknown) => ({ problem: notRead(error) }));
        if (controller.signal.aborted) return;
        setRead((earlier) => ({ ...earlier, [host]: reading }));
      }
    }
    for (let index = 0; index < AT_ONCE; index += 1) void work();
    return () => controller.abort();
  }, [websites]);

  return (
    <Section
      id="websites-title"
      className={compact ? "mt-4 sm:mt-6" : undefined}
      title={title}
      description={
        budget
          ? "These public prices are for reference. Check them against your limit on each seller’s website."
          : "Not on XVOIS. The prices come from public pages and nobody confirmed them. You buy on the website itself."
      }
    >
      <ul className="divide-y border-y">
        {websites.map((website) => (
          <Website key={website.host} website={website} reading={read[website.host]} />
        ))}
      </ul>
    </Section>
  );
}

function Website({ website: { host, url, title }, reading }: { website: OtherWebsite; reading?: Reading }) {
  const glance = reading && !("problem" in reading) ? reading : undefined;
  const words = plainText(title || glance?.name || "");
  return (
    <li className="py-6" aria-busy={!reading}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="min-w-0 font-medium break-all">{host}</h3>
        <Badge>Not joined</Badge>
      </div>
      {words && words !== host ? <p className="text-note break-words text-muted">{words}</p> : null}
      {!reading ? <p className="mt-3 text-muted">Reading prices...</p> : null}
      {reading && "problem" in reading ? <p className="mt-3 text-muted">{reading.problem}</p> : null}
      {glance ? (
        <>
          {glance.offers.length > 0 ? (
            <Prices offers={glance.offers} />
          ) : (
            <p className="mt-3 text-muted">XVOIS found no price it could read.</p>
          )}
          <p className="mt-2 text-note text-muted">Read on {TIME.format(new Date(glance.readAt))}</p>
        </>
      ) : null}
      <OutsideLink url={url} className={cn(buttonVariants({ variant: "secondary", size: "sm" }), "mt-4")}>
        Open website
        <span className="sr-only"> {host}</span>
      </OutsideLink>
    </li>
  );
}

function Prices({
  offers,
  domain,
}: {
  offers: ReadonlyArray<{ title: string; price: string; sourceUrl?: string; quoteOfferId?: string }>;
  domain?: string;
}) {
  return (
    <ul className="mt-3 space-y-2">
      {offers.map(({ title, price, sourceUrl, quoteOfferId }) => (
        <li key={quoteOfferId ?? `${title} ${price}`}>
          <p className="flex flex-wrap justify-between gap-x-4">
            <span className="min-w-0 break-words">{plainText(title)}</span>
            <span className="min-w-0 break-words">{plainText(price)}</span>
          </p>
          {sourceUrl ? (
            <p className="text-note text-muted">
              <SourceLink url={sourceUrl} />
            </p>
          ) : null}
          {domain && quoteOfferId ? (
            <a aria-label={`Get a signed quote for ${plainText(title)}`} className={LINE_LINK} href={quotePath(domain, quoteOfferId)}>
              Get a signed quote
            </a>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** Leads to a website that XVOIS does not know, so it gets no name and no recommendation from here. */
function OutsideLink({ url, className, children }: { url: string; className: string; children: ReactNode }) {
  const address = webAddress(url);
  if (!address) return null;
  return (
    <a href={address} target="_blank" rel="noopener noreferrer nofollow ugc" className={className}>
      {children}
      <span className="sr-only"> (opens a new tab)</span>
    </a>
  );
}

/** For owners who find their website here. */
function YourWebsite() {
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<"writing" | "sending" | "sent">("writing");
  const field = useRef<HTMLInputElement>(null);

  async function send(event: FormEvent) {
    event.preventDefault();
    if (state === "sending") return;
    const page = siteAddress(address);
    if (!page) {
      setError("Enter a website address, for example yourshop.com.");
      field.current?.focus();
      return;
    }
    setError(null);
    setState("sending");
    try {
      await reportAgent(new URL(page).hostname, "Asks XVOIS to leave this website out of the search.");
      setState("sent");
    } catch (reason) {
      setError(messageOf(reason));
      setState("writing");
      field.current?.focus();
    }
  }

  return (
    <Section
      id="your-website"
      title="Is it your website?"
      description="Make an agent, and buyers get answers that you approved. Or ask XVOIS to leave your website out."
    >
      <div className="flex flex-wrap gap-2">
        <Link href="/sites/new" className={buttonVariants({ variant: "secondary" })}>
          Make your agent
        </Link>
        {open ? null : (
          <Button variant="ghost" onClick={() => setOpen(true)}>
            Leave my website out
          </Button>
        )}
      </div>
      {state === "sent" ? (
        <p role="status" className="mt-4">
          Thank you. A person at XVOIS checks this and then takes the website out.
        </p>
      ) : open ? (
        <form noValidate onSubmit={(event) => void send(event)} className="mt-6 max-w-measure">
          <Field
            ref={field}
            id="leave-out"
            label="Your website"
            autoFocus
            inputMode="url"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="yourshop.com"
            value={address}
            error={error}
            onChange={(event) => {
              setAddress(event.target.value);
              setError(null);
            }}
            action={
              <Button type="submit" variant="secondary" aria-disabled={state === "sending"}>
                {state === "sending" ? "Sending" : "Send"}
              </Button>
            }
          />
        </form>
      ) : null}
    </Section>
  );
}
