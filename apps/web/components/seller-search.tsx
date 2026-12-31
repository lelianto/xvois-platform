"use client";

import type { Glance } from "@xvois/onboarding/contract";
import { ArrowUp, X } from "lucide-react";
import Link from "next/link";
import { type FormEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useBuyerSearch } from "@/components/buyer-search-context";
import { PageContainer, PageMain, PageTitle, Section } from "@/components/page-container";
import { VoiceField } from "@/components/search-voice";
import { messageOf, Problem, SourceLink } from "@/components/sites/parts";
import { offersToAsk, SignedPrices } from "@/components/signed-prices";
import type { UcpPartnerOffer } from "@/lib/ucp-checkout";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants, LINE_LINK, TEXT_LINK } from "@/components/ui/button";
import { Choices } from "@/components/ui/choices";
import { Field } from "@/components/ui/field";
import { Fold } from "@/components/ui/fold";
import { VoisAvatar, VoisBar, VoisBrand, VoisMessage } from "@/components/vois";
import { type CheckoutAttempt, rememberedCheckouts, VoisCheckout } from "@/components/vois-checkout";
import { BILLING, minorUnitDigits } from "@/lib/agent/offers";
import { formatMoney } from "@/lib/quote-check";
import { limitExample } from "@/lib/quote-desk";
import { agentPath, quotePath } from "@/lib/quote-path";
import { searchAmount, searchBudgetFollowUp, searchTranscript, type SearchVoiceLanguage } from "@/lib/search-transcript";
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
  VOIS_CHAT_PATH,
  type WebState,
} from "@/lib/seller-search";
import { plainText, reportAgent, SitesError, webAddress } from "@/lib/sites-client";
import { cn } from "@/lib/utils";

/** Websites that are read at the same time. */
const AT_ONCE = 2;
const TIME = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeStyle: "short" });
const CURRENCIES = new Intl.ListFormat("en", { type: "disjunction" });
const CHEAPER = /^(?:(?:show|find)(?: me)? |cari(?:kan)? (?:yang )?)?(?:cheaper(?: offers)?|lebih murah)[.!?]*$/i;
const NEED_FIRST = "Say what you are looking for first, then give a budget.";

type Turn = {
  id: number;
  message: string;
  query: string;
  budget: SearchBudget | undefined;
  result?: SearchResult;
  error?: string;
};

function requestFrom(text: string, currency?: SearchBudget["currency"]) {
  return searchTranscript(text.replace(/,\s*(?=(?:budget|anggaran|under|maksimal)\b)/i, " "), currency);
}

function replyTitle(result: SearchResult, budget?: SearchBudget): string {
  if (result.kind === "address") {
    if (!result.agent) return `${result.host} has no agent on XVOIS yet`;
    if (budget && !result.agent.offers.length) return `No listed prices within your limit at ${result.host}`;
    return `${result.host} has an agent`;
  }
  const count = result.agents.length + result.websites.length;
  if (!count) return budget ? "No listed prices within your limit" : "No sellers found";
  if (result.websites.length && result.agents.length) return `${count} results found`;
  const kind = result.agents.length ? "seller" : "website";
  return `${count} ${kind}${count === 1 ? "" : "s"} found`;
}

function rememberedSearch(): { query: string; budget?: SearchBudget } | undefined {
  const saved = window.history.state?.buyerSearch;
  if (!saved || typeof saved.query !== "string" || !saved.query || saved.query.length > 300) return undefined;
  const budget = saved.budget as SearchBudget | undefined;
  if (
    budget &&
    (!Number.isSafeInteger(budget.amount) ||
      budget.amount <= 0 ||
      !SEARCH_CURRENCIES.includes(budget.currency) ||
      !SEARCH_UNITS.includes(budget.billingUnit))
  )
    return undefined;
  return { query: saved.query, budget };
}

export function SellerSearch({
  initial = "",
  compareEmail = false,
  ucpOffers = [],
}: {
  initial?: string;
  compareEmail?: boolean;
  ucpOffers?: readonly UcpPartnerOffer[];
}) {
  const workspace = useBuyerSearch();
  const handoff = workspace?.handoff;
  const setHandoff = workspace?.setHandoff;
  const openedFromVois = useRef(Boolean(handoff)).current;
  const consumed = useRef<typeof handoff>(undefined);
  const [text, setText] = useState(initial);
  const [textError, setTextError] = useState<string | null>(null);
  const [limit, setLimit] = useState("");
  const [currency, setCurrency] = useState<SearchBudget["currency"]>("USD");
  const [voiceLanguage, setVoiceLanguage] = useState<SearchVoiceLanguage>("en-US");
  const [billingUnit, setBillingUnit] = useState<SearchBudget["billingUnit"]>("once");
  const [budgetError, setBudgetError] = useState<string | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [checkoutTurns, setCheckoutTurns] = useState<ReadonlySet<number>>(() => new Set());
  const [resumedCheckouts, setResumedCheckouts] = useState<CheckoutAttempt[]>([]);
  const availableUcpOffers = ucpOffers.filter(
    ({ seller, offer }) =>
      !resumedCheckouts.some(
        ({ domain, offerId, checkout }) =>
          seller === domain && offer === offerId && checkout?.status !== "confirmed" && checkout?.status !== "closed",
      ),
  );
  const lastTurn = turns.at(-1);
  const found = lastTurn?.result;
  const searching = Boolean(lastTurn && !lastTurn.result && !lastTurn.error);
  const [lowest, setLowest] = useState<number>();
  const field = useRef<HTMLInputElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  const limitField = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const running = useRef<AbortController | null>(null);
  const nextTurn = useRef(0);

  useEffect(() => setResumedCheckouts(rememberedCheckouts()), []);

  function updateResumedCheckout(requestId: string, attempt?: CheckoutAttempt) {
    setResumedCheckouts((earlier) => earlier.flatMap((entry) => (entry.requestId === requestId ? (attempt ? [attempt] : []) : [entry])));
  }

  const search = useCallback(async (wanted: string, budget?: SearchBudget, address?: string, message = wanted) => {
    running.current?.abort();
    window.history.replaceState({ ...window.history.state, buyerSearch: { query: wanted, budget } }, "", address);
    const controller = new AbortController();
    running.current = controller;
    const id = nextTurn.current++;
    const turn = { id, message, query: wanted, budget };
    const finish = (update: Pick<Turn, "result" | "error">) =>
      setTurns((earlier) => earlier.map((entry) => (entry.id === id ? { ...entry, ...update } : entry)));
    setTurns((earlier) => [...earlier.filter((entry) => entry.result || entry.error), turn]);
    setLowest(undefined);
    try {
      const result = await searchSellers(wanted, controller.signal, budget);
      if (controller.signal.aborted) return;
      finish({ result });
    } catch (error) {
      if (controller.signal.aborted) return;
      finish({ error: messageOf(error) });
      setText((draft) => draft || message);
    }
  }, []);

  useEffect(() => {
    if (!found) return;
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView?.({ block: "nearest" });
  }, [found]);

  useEffect(() => {
    if (searching && thread.current) thread.current.scrollTop = thread.current.scrollHeight;
  }, [searching]);

  const applyBudget = useCallback((budget: SearchBudget) => {
    const digits = minorUnitDigits(budget.currency);
    setLimit((budget.amount / 10 ** digits).toFixed(digits));
    setCurrency(budget.currency);
    setBillingUnit(budget.billingUnit);
    setBudgetError(null);
  }, []);

  useEffect(() => {
    const saved = rememberedSearch();
    if (!openedFromVois && saved && (!initial || initial.trim() === saved.query)) {
      setText(saved.query);
      if (saved.budget) applyBudget(saved.budget);
      void search(saved.query, saved.budget);
    } else if (!openedFromVois && siteAddress(initial)) {
      // A shared link can open a website. Other shared search terms still wait for Search.
      void search(initial.trim());
    }
    return () => running.current?.abort();
  }, [initial, search, applyBudget, openedFromVois]);

  useEffect(() => {
    if (!handoff || consumed.current === handoff) return;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      consumed.current = handoff;
      const draft = requestFrom(handoff.question);
      setVoiceLanguage(handoff.language);
      if (searchBudgetFollowUp(handoff.question)) {
        setText(handoff.question);
        setTextError(NEED_FIRST);
      } else if (draft.text) {
        if (draft.budget) applyBudget(draft.budget);
        void search(draft.text, draft.budget, undefined, handoff.question);
      }
      setHandoff?.(null);
    });
    return () => {
      active = false;
    };
  }, [handoff, search, setHandoff, applyBudget]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (searching) return;
    const message = text.trim();
    const cheaper = CHEAPER.test(message);
    const followUpBudget = searchBudgetFollowUp(message, { previous: lastTurn?.budget, currency, billingUnit });
    if (followUpBudget === "invalid") {
      setTextError(lastTurn ? "Enter a budget amount such as “Rp100.000” or “$25”." : NEED_FIRST);
      field.current?.focus();
      return;
    }
    if (cheaper || followUpBudget) {
      const budget = cheaper
        ? lastTurn?.budget && lowest && lowest > 1
          ? { ...lastTurn.budget, amount: lowest - 1 }
          : undefined
        : followUpBudget;
      if (!lastTurn || !budget) {
        setTextError(!lastTurn ? NEED_FIRST : "Send a budgeted request first, or enter a new limit such as “under Rp100.000”.");
        field.current?.focus();
        return;
      }
      applyBudget(budget);
      setText("");
      setTextError(null);
      void search(lastTurn.query, budget, undefined, message);
      return;
    }
    const draft = requestFrom(message, currency);
    if (!draft.text) {
      setTextError("Say what you need, or enter the address of a website.");
      field.current?.focus();
      return;
    }
    const entered = searchAmount(limit, currency);
    if (!draft.budget && entered === "invalid") {
      setBudgetError(`Enter an amount such as ${limitExample(currency)}.`);
      const settings = limitField.current?.closest("details");
      if (settings) settings.open = true;
      limitField.current?.focus();
      return;
    }
    const budget = draft.budget ?? (entered && entered !== "invalid" ? { ...entered, billingUnit } : undefined);
    if (draft.budget) {
      applyBudget(draft.budget);
    } else if (budget) {
      setCurrency(budget.currency);
    }
    setText("");
    setTextError(null);
    void search(draft.text, budget, openedFromVois ? undefined : searchPath(draft.text), message);
  }

  function fillFromVoice(transcript: string) {
    const followUp = searchBudgetFollowUp(transcript, { previous: lastTurn?.budget, currency, billingUnit });
    const spoken = followUp ? { text: transcript } : requestFrom(transcript, currency);
    setText(spoken.text.slice(0, 300));
    setTextError(null);
    if (spoken.budget) applyBudget(spoken.budget);
    field.current?.focus();
  }

  return (
    <PageMain data-vois-workspace className="flex h-dvh min-h-0 flex-col bg-surface">
      <VoisBar
        pageAligned
        title={
          <PageTitle id="vois-chat-title" compact tabIndex={-1}>
            <VoisBrand />
          </PageTitle>
        }
        close={
          <Link href="/" aria-label="Close Vois chat" className={buttonVariants({ variant: "ghost", size: "icon" })}>
            <X aria-hidden="true" className="size-4" />
          </Link>
        }
      />
      <div ref={thread} className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-width:none]">
        <PageContainer className="flex min-h-full max-w-bar flex-col py-6">
          {!lastTurn && resumedCheckouts.length === 0 ? (
            <p className="mx-auto my-auto max-w-measure text-center text-lead text-muted">
              Tell me what you need and what you can spend. You can also enter a seller’s website.
            </p>
          ) : null}
          <div role="log" aria-label="Vois conversation" className="mt-auto">
            {resumedCheckouts.map((attempt) => (
              <div className="mb-6" key={attempt.requestId}>
                <VoisCheckout resume={attempt} onChange={updateResumedCheckout} />
              </div>
            ))}
            {lastTurn ? (
              <ol className="space-y-8">
                {turns.map(({ id, message, result, budget, error }) => (
                  <li key={id} className="space-y-4">
                    <VoisMessage>{message}</VoisMessage>
                    <article aria-label="Vois reply" className="relative min-w-0">
                      <div className="mb-2 lg:absolute lg:top-0 lg:right-full lg:mr-3 lg:mb-0">
                        <VoisAvatar floating={id === lastTurn.id} />
                      </div>
                      <div className="min-w-0">
                        {error ? (
                          <Problem>{error}</Problem>
                        ) : !result ? (
                          <p role="status" className="text-muted">
                            Vois is looking for sellers…
                          </p>
                        ) : id === lastTurn.id || checkoutTurns.has(id) ? (
                          <Results
                            result={result}
                            budget={budget}
                            heading={id === lastTurn.id ? heading : undefined}
                            onLowest={id === lastTurn.id ? setLowest : undefined}
                            ucpOffers={availableUcpOffers}
                            onCheckout={() => setCheckoutTurns((active) => (active.has(id) ? active : new Set(active).add(id)))}
                          />
                        ) : (
                          <p className="text-muted">{replyTitle(result, budget)}</p>
                        )}
                      </div>
                    </article>
                  </li>
                ))}
              </ol>
            ) : null}
          </div>
        </PageContainer>
      </div>
      <PageContainer className="shrink-0 max-w-bar pb-3">
        <div data-vois-composer className="rounded-panel border bg-surface px-3 pt-2 shadow-panel sm:px-4">
          <form id="vois-message" action={VOIS_CHAT_PATH} aria-label="Message Vois" noValidate onSubmit={submit}>
            <VoiceField
              ref={field}
              id="need"
              name="q"
              label={<span className="sr-only">What do you need?</span>}
              autoComplete="off"
              enterKeyHint="send"
              maxLength={300}
              placeholder="Message Vois"
              value={text}
              error={textError}
              language={voiceLanguage}
              voiceDisabled={searching}
              onTranscript={fillFromVoice}
              confirmation="Review the message, then send it."
              onChange={(event) => {
                setText(event.target.value);
                setTextError(null);
              }}
              inlineAction
              action={
                <Button type="submit" size="icon" className="sm:size-11" aria-label="Send message" disabled={searching}>
                  <ArrowUp aria-hidden="true" className="size-5" />
                </Button>
              }
            />
          </form>
          <Fold summary="Budget, billing and voice settings">
            <div className="max-h-[min(40dvh,24rem)] space-y-4 overflow-y-auto overscroll-contain py-2">
              <Field
                form="vois-message"
                ref={limitField}
                id="search-budget"
                label="Maximum listed price (optional)"
                inputMode="decimal"
                maxLength={24}
                placeholder={limitExample(currency)}
                value={limit}
                error={budgetError}
                help={`${currency} · ${BILLING[billingUnit]}. Applies to one listed unit before separately charged tax and fees.`}
                onChange={(event) => {
                  const value = event.target.value;
                  const entered = searchAmount(value, currency);
                  setLimit(value);
                  if (entered && entered !== "invalid") setCurrency(entered.currency);
                  setBudgetError(null);
                }}
              />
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
              {compareEmail ? (
                <a href="/compare" className={LINE_LINK}>
                  Compare email sending offers
                </a>
              ) : null}
              <YourWebsite />
            </div>
          </Fold>
        </div>
      </PageContainer>
    </PageMain>
  );
}

const WEB_TEXT: Record<Exclude<WebState, "searched" | "skipped">, string> = {
  off: "XVOIS cannot search other websites right now. Enter the address of a website to see its prices.",
  limited: "XVOIS has reached its limit of web searches for now. Try again later, or enter the address of a website.",
  failed: "The web search does not answer right now. Try again in a minute, or enter the address of a website.",
};

function Results(props: {
  result: SearchResult;
  budget: SearchBudget | undefined;
  heading?: React.RefObject<HTMLHeadingElement | null>;
  onLowest?: (amount?: number) => void;
  ucpOffers: readonly UcpPartnerOffer[];
  onCheckout: () => void;
}) {
  const { result, heading, budget, onLowest, ucpOffers, onCheckout } = props;
  // The same list for every render, so the sellers are asked once.
  const one = useMemo(() => (result.kind === "address" && result.agent ? [result.agent] : []), [result]);
  const title = (
    <h2 ref={heading} tabIndex={-1} className="scroll-mt-24 text-heading break-words outline-none">
      {replyTitle(result, budget)}
    </h2>
  );

  if (result.kind === "address") {
    const { agent, websites } = result;
    if (agent) {
      return (
        <>
          {title}
          {budget ? <SignedPrices agents={one} budget={budget} onLowest={onLowest} ucpOffers={ucpOffers} onCheckout={onCheckout} /> : null}
          <Agents agents={[agent]} budget={budget} />
        </>
      );
    }
    return (
      <>
        {title}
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
  return (
    <>
      {title}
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
      {budget && agents.length > 0 ? (
        <SignedPrices agents={agents} budget={budget} onLowest={onLowest} ucpOffers={ucpOffers} onCheckout={onCheckout} />
      ) : null}
      {agents.length > 0 ? <Agents agents={agents} budget={budget} /> : null}
      {websites.length > 0 ? <Websites title="Other websites" websites={websites} budget={budget} compact={agents.length === 0} /> : null}
      {web !== "searched" && web !== "skipped" ? (
        <p className="mx-auto mt-8 max-w-measure text-center text-muted">{WEB_TEXT[web]}</p>
      ) : null}
      {articles.length > 0 ? (
        <Section
          id="articles-title"
          stacked
          className="mt-6 sm:mt-8"
          title="Articles about it"
          description="These pages write about sellers. XVOIS did not check them."
        >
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
  const checked = new Set(budget ? offersToAsk(agents).map(({ domain, offerId }) => `${domain} ${offerId}`) : []);
  const listed = agents.flatMap((agent) => {
    const offers = agent.offers.filter(({ quoteOfferId }) => !quoteOfferId || !checked.has(`${agent.domain} ${quoteOfferId}`));
    return offers.length || !agent.offers.length ? [{ ...agent, offers }] : [];
  });
  if (!listed.length) return null;
  return (
    <Section
      id="agents-title"
      stacked
      className="mt-4 sm:mt-6"
      title={budget ? "Listed prices within your limit" : "With an agent"}
      description={
        budget
          ? `Up to ${formatMoney(budget)} ${BILLING[budget.billingUnit]}. Check the signed total for tax, fees and current terms.`
          : "Ask these sellers right away. Their owners approved these prices."
      }
    >
      <ul className="mt-4 grid gap-4 sm:grid-cols-2">
        {listed.map(({ domain, name, offers, otherCurrencies }) => (
          <li key={domain} className="rounded-panel border bg-surface p-4 sm:p-6">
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
      stacked
      className={compact ? "mt-4 sm:mt-6" : "mt-6 sm:mt-8"}
      title={title}
      description={
        budget
          ? "These public prices are for reference. Check them against your limit on each seller’s website."
          : "Not on XVOIS. The prices come from public pages and nobody confirmed them. You buy on the website itself."
      }
    >
      <ul className="mt-4 divide-y border-y">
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
      stacked
      className="mt-4 sm:mt-6"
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
