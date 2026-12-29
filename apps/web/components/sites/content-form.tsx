"use client";

import { readBuyLink } from "@xvois/onboarding/buy-links";
import type { ApprovalInput, ContentPart, OfferItem, OwnerStatement, PageItem, SiteDetails } from "@xvois/onboarding/contract";
import { createContext, useContext, type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import {
  choiceOf,
  type ContentChanges,
  describeStatement,
  isCurrency,
  itemsToCheck,
  keyOf,
  parseAmount,
  type PERIOD_TEXT,
  TAX_TEXT,
} from "@/components/sites/content";
import { SourceLink } from "@/components/sites/parts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Choices } from "@/components/ui/choices";
import { Field } from "@/components/ui/field";
import { Fold } from "@/components/ui/fold";
import { Notice } from "@/components/ui/notice";
import { minorUnitDigits } from "@/lib/agent/offers";
import { plainText } from "@/lib/sites-client";
import { cn } from "@/lib/utils";

type Statement<K extends OwnerStatement["kind"]> = Extract<OwnerStatement, { kind: K }>;
/** The key of the address for all prices, next to the ids of single prices. */
const ALL_PRICES = "";

/** What is wrong with a typed address, in the words that the API uses too. */
function linkProblem(typed: string): string | undefined {
  try {
    readBuyLink(typed);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : "This address does not work.";
  }
}

/** The API takes no more in one approval. */
const MAX_STATEMENTS = 40;

/** The buttons stay at the end of the screen while the form is longer than it. `data-bar` keeps fields from hiding below them. */
const BAR = "sticky bottom-0 z-10 -mx-4 border-t bg-surface p-4";

/** A field in a closed part of the page cannot take the focus, so its part opens first. */
function show(field: HTMLElement | null | undefined) {
  const part = field?.closest("details");
  if (part) part.open = true;
  field?.focus();
}

type Tax = "unsaid" | "included" | "excluded";
type FeePayer = "unsaid" | "buyer" | "seller";
type FeeInput = { paidBy: FeePayer; amount: string };
type ComparisonInput = { emails: string; packs: string };
const NO_COMPARISON: ComparisonInput = { emails: "", packs: "1" };
const feeKey = (offerId: string, kind: string) => JSON.stringify([offerId, kind]);
const feePayers = [
  { value: "unsaid", label: "Leave it open" },
  { value: "buyer", label: "Buyer pays" },
  { value: "seller", label: "Seller pays" },
] as const;

const TAX_OPTIONS = [
  { value: "unsaid", label: "Leave it open" },
  { value: "included", label: "Tax is included" },
  { value: "excluded", label: "Tax is added" },
] as const;

/** One thing the owner can approve, with the place it comes from. The whole line is the target, except the link. */
function CheckRow(props: {
  title: string;
  detail?: ReactNode;
  mark?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  /** Marks the line that the owner was sent to. */
  highlight?: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  return (
    <li
      data-highlight={props.highlight || undefined}
      className={cn("py-3", props.highlight && "-mx-3 rounded-control px-3 ring-2 ring-copper")}
    >
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2 has-disabled:cursor-default">
        <input
          type="checkbox"
          className="mt-0.5 size-5 shrink-0 accent-ink"
          checked={props.checked}
          disabled={props.disabled}
          onChange={(event) => props.onChange(event.target.checked)}
        />
        <span className="flex min-w-0 flex-1 flex-wrap justify-between gap-x-4 gap-y-1 font-medium">
          <span className="min-w-0 break-words">{props.title}</span>
          <span className="flex flex-wrap items-center gap-2">
            {props.detail}
            {props.mark}
          </span>
        </span>
      </label>
      <div className="space-y-1 pl-8">{props.children}</div>
    </li>
  );
}

/** In a menu of the running agent the title of the page is right above, and not a step title. */
const NOTHING: ReadonlySet<string> = new Set();
const InMenu = createContext(false);

function Part({ title, text, action, children }: { title: string; text: string; action?: ReactNode; children: ReactNode }) {
  const inMenu = useContext(InMenu);
  const Title = inMenu ? "h2" : "h3";
  return (
    <section>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Title className={inMenu ? "text-heading" : "font-medium"}>{title}</Title>
        {action}
      </div>
      <p className="mt-1 max-w-measure text-muted">{text}</p>
      <div className="mt-3">{children}</div>
    </section>
  );
}

/**
 * The owner decides what the agent may say. The first time everything that can be approved is ticked and shown in full above the
 * button. Later nothing is ticked for the owner: choices are kept per exact text, so a changed or new text always starts unticked.
 */
export function ContentForm({
  site,
  part,
  changes,
  busy,
  settingUp,
  preselect,
  guided = 0,
  problem,
  onSave,
  onCancel,
}: {
  site: SiteDetails;
  /** Shows and saves only this part. Without it, the form is about everything. */
  part?: ContentPart;
  changes: ContentChanges;
  busy: boolean;
  /** The agent is not live yet, so saving can also put it live. */
  settingUp: boolean;
  /** Starts with everything ticked. Only read when the form appears. */
  preselect: boolean;
  /** The owner came from a notice: go to what waits, mark it, and keep the marked button in view until it is saved. Counts up
   * with each time, and zero is not at all. */
  guided?: number;
  problem?: ReactNode;
  onSave: (input: ApprovalInput, goLive: boolean) => void;
  onCancel?: () => void;
}) {
  const [hostedQuoteKey, setHostedQuoteKey] = useState(site.hostedQuoteKey === true);
  const withPrices = part !== "pages";
  const withPages = part !== "prices";
  const pages = withPages ? site.pages : [];
  const offers = withPrices ? site.offers : [];
  const [chosen, setChosen] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        [...pages, ...offers]
          .filter((item) => item.approved || (preselect && !("approvable" in item && !item.approvable)))
          .map((item) => choiceOf(item)),
      ),
  );
  const [taxes, setTaxes] = useState<Readonly<Record<string, Tax>>>(() =>
    Object.fromEntries(
      site.statements
        .filter((item): item is Statement<"tax"> => item.kind === "tax")
        .map((item) => [item.offerId, item.included ? "included" : "excluded"]),
    ),
  );
  const [taxRates, setTaxRates] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(
      site.statements.flatMap((item) =>
        item.kind === "tax" && item.ratePercent !== undefined ? [[item.offerId, String(item.ratePercent)]] : [],
      ),
    ),
  );
  const [fees, setFees] = useState<Readonly<Record<string, FeeInput>>>(() => {
    const currencies = new Map(site.offers.map(({ id, currency }) => [id, currency]));
    return Object.fromEntries(
      site.statements.flatMap((item) => {
        if (item.kind !== "fee") return [];
        const currency = currencies.get(item.offerId);
        const amount = item.amount !== undefined && currency ? String(item.amount / 10 ** minorUnitDigits(currency)) : "";
        return [[feeKey(item.offerId, item.feeKind), { paidBy: item.paidBy, amount }] as const];
      }),
    );
  });
  const [comparisons, setComparisons] = useState<Readonly<Record<string, ComparisonInput>>>(() =>
    Object.fromEntries(
      site.offers.flatMap(({ id, comparison }) =>
        comparison ? [[id, { emails: String(comparison.emailsPerPack), packs: String(comparison.maxPacks) }] as const] : [],
      ),
    ),
  );
  const [added, setAdded] = useState<ReadonlyArray<Statement<"fact" | "price">>>(() =>
    site.statements.filter(
      (item): item is Statement<"fact" | "price"> => (withPages && item.kind === "fact") || (withPrices && item.kind === "price"),
    ),
  );
  const [savedLinks] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(
      site.statements
        .filter((item): item is Statement<"link"> => item.kind === "link")
        .map((item) => [item.offerId ?? ALL_PRICES, item.to]),
    ),
  );
  /** The first time, the seller's own address is filled in like everything else is ticked. One to another website is only offered. */
  const [filledIn] = useState(() => {
    const best = site.foundLinks?.[0];
    return preselect && withPrices && !savedLinks[ALL_PRICES] && best && !best.elsewhere ? best : undefined;
  });
  const [links, setLinks] = useState(filledIn ? { ...savedLinks, [ALL_PRICES]: filledIn.to } : savedLinks);
  const [linkErrors, setLinkErrors] = useState<Readonly<Record<string, string>>>({});
  const linkFields = useRef(new Map<string, HTMLInputElement>());
  /** Decided once, so the page never closes a part that somebody opened. */
  const [openAdd] = useState(
    () => added.length > 0 || (part ? pages.length + offers.length : pages.length) === 0 || offers.some((offer) => !offer.approvable),
  );
  const [fact, setFact] = useState("");
  const [factError, setFactError] = useState<string | null>(null);
  const [price, setPrice] = useState({ title: "", amount: "", currency: "", period: "month" as Statement<"price">["period"] });
  const [priceErrors, setPriceErrors] = useState<{ title?: string; amount?: string; currency?: string }>({});
  const [refused, setRefused] = useState<string | null>(null);
  const factField = useRef<HTMLInputElement>(null);
  const titleField = useRef<HTMLInputElement>(null);
  const amountField = useRef<HTMLInputElement>(null);
  const currencyField = useRef<HTMLInputElement>(null);
  const refusedNote = useRef<HTMLDivElement>(null);
  const addedList = useRef<HTMLHeadingElement>(null);

  /** Everything that saving would send. The form appears again after saving, so it starts from what is saved. */
  const now = JSON.stringify([
    [...chosen].sort(),
    Object.entries(taxes)
      .filter(([, tax]) => tax !== "unsaid")
      .sort(),
    Object.entries(taxRates)
      .filter(([, rate]) => rate.trim())
      .sort(),
    Object.entries(fees)
      .filter(([, fee]) => fee.paidBy !== "unsaid" || fee.amount.trim())
      .sort(),
    Object.entries(links)
      .map(([key, to]) => [key, to.trim()])
      .filter(([, to]) => to)
      .sort(),
    Object.entries(comparisons)
      .map(([id, { emails, packs }]) => [id, emails.trim(), packs.trim() || "1"])
      .filter(([, emails]) => emails)
      .sort(),
    added,
    hostedQuoteKey,
  ]);
  const [atStart] = useState(now);
  const changed = now !== atStart;

  const isChosen = (item: PageItem | OfferItem) => chosen.has(choiceOf(item));
  const chosenPages = pages.filter(isChosen);
  const chosenOffers = offers.filter((offer) => offer.approvable && isChosen(offer));
  const taxOf = (offer: OfferItem): Tax => (offer.tax !== "unknown" ? offer.tax : (taxes[offer.id] ?? "unsaid"));
  const needsRate = (offer: OfferItem) => taxOf(offer) === "excluded" && offer.taxRatePercent === undefined;
  const openFees = (offer: OfferItem) =>
    (offer.fees ?? []).filter(({ paidBy, amountKnown }) => paidBy === "unknown" || (paidBy === "buyer" && !amountKnown));

  function choose(items: ReadonlyArray<PageItem | OfferItem>, on: boolean) {
    setRefused(null);
    setChosen((current) => {
      const next = new Set(current);
      for (const item of items) {
        if (on) next.add(choiceOf(item));
        else next.delete(choiceOf(item));
      }
      return next;
    });
  }

  const currency = price.currency.trim().toUpperCase();
  const amount = isCurrency(currency) ? parseAmount(price.amount, currency) : undefined;
  const typedPrice: Statement<"price"> | undefined =
    price.title.trim() && amount !== undefined
      ? { kind: "price", title: price.title.trim(), amount, currency, period: price.period }
      : undefined;

  /** The same sentence twice says nothing new. */
  function addStatement(statement: Statement<"fact" | "price">) {
    setAdded((all) => [...all.filter((item) => describeStatement(item) !== describeStatement(statement)), statement]);
  }

  function addFact() {
    const text = fact.trim();
    if (!text) {
      setFactError("Write the fact first.");
    } else {
      addStatement({ kind: "fact", text });
      setFact("");
      setFactError(null);
      setRefused(null);
    }
    factField.current?.focus();
  }

  function addPrice() {
    if (typedPrice) {
      addStatement(typedPrice);
      setPrice({ title: "", amount: "", currency, period: price.period });
      setPriceErrors({});
      setRefused(null);
      titleField.current?.focus();
      return;
    }
    const errors = {
      ...(price.title.trim() ? {} : { title: "Say what the price is for." }),
      ...(isCurrency(currency) ? {} : { currency: "Use three letters, for example USD or IDR." }),
      ...(amount === undefined && isCurrency(currency) ? { amount: "Write the amount as 1250 or 1250.50, above zero." } : {}),
      ...(price.amount.trim() ? {} : { amount: "Enter the amount." }),
    };
    setPriceErrors(errors);
    (errors.title ? titleField : errors.amount ? amountField : currencyField).current?.focus();
  }

  /** What is not saved, or what the owner was sent here to save, keeps its button in view. In the setup a phone always does. */
  const sticks = guided > 0 || (part !== undefined && changed);

  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (!guided) return;
    const row = form.current?.querySelector<HTMLElement>("[data-highlight]");
    row?.querySelector("input")?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "center" });
  }, [guided]);

  function refuse(message: string) {
    setRefused(message);
    window.requestAnimationFrame(() => refusedNote.current?.focus());
  }

  function save(event: FormEvent, goLive: boolean) {
    event.preventDefault();
    if (busy) return;
    // Something typed but not added would be lost without a word.
    if (fact.trim()) {
      setFactError("Press “Add fact” first, or empty this field.");
      show(factField.current);
      return;
    }
    if (price.title.trim() || price.amount.trim()) {
      setPriceErrors({ title: "Press “Add price” first, or empty these fields." });
      show(titleField.current);
      return;
    }
    /** What the other menu already gives the agent to say. */
    const elsewhere = {
      prices: site.pages.some((page) => page.approved) || site.statements.some(({ kind }) => kind === "fact"),
      pages: site.offers.some((offer) => offer.approved),
    };
    if (chosenPages.length + chosenOffers.length + added.length === 0 && !(part && elsewhere[part])) {
      refuse("Tick at least one page or price, or add a fact. Without it the agent has nothing to say.");
      return;
    }
    // An unticked price shows no field, so it keeps the address that was saved before.
    const linkOf = (offer: OfferItem) => (chosenOffers.includes(offer) ? links : savedLinks)[offer.id];
    const typedLinks = (
      withPrices ? [[ALL_PRICES, links[ALL_PRICES]] as const, ...offers.map((offer) => [offer.id, linkOf(offer)] as const)] : []
    ).flatMap(([key, to]) => (to?.trim() ? [{ key, to: to.trim() }] : []));
    const wrong = typedLinks.flatMap(({ key, to }) => {
      const problem = linkProblem(to);
      return problem ? [[key, problem] as const] : [];
    });
    setLinkErrors(Object.fromEntries(wrong));
    if (wrong.length > 0) {
      // The first one on the page: single prices come before the address for all.
      const first = wrong.find(([key]) => key !== ALL_PRICES) ?? wrong[0];
      if (first) show(linkFields.current.get(first[0]));
      return;
    }
    const linkStatements = typedLinks.map(
      ({ key, to }): OwnerStatement => ({ kind: "link", to, ...(key === ALL_PRICES ? {} : { offerId: key }) }),
    );
    const costStatements: OwnerStatement[] = [];
    const offerChoices: ApprovalInput["offers"] = [];
    for (const offer of chosenOffers) {
      let comparison: NonNullable<ApprovalInput["offers"][number]["comparison"]> | null | undefined;
      if (offer.comparisonEligible) {
        const typed = comparisons[offer.id] ?? NO_COMPARISON;
        const emails = typed.emails.trim();
        const packs = typed.packs.trim() || "1";
        if (
          emails &&
          (!/^\d+$/.test(emails) ||
            Number(emails) < 1 ||
            Number(emails) > 100_000_000 ||
            !/^\d+$/.test(packs) ||
            Number(packs) < 1 ||
            Number(packs) > 1_000)
        ) {
          refuse(`Enter a valid email capacity and pack limit for ${plainText(offer.title)}.`);
          return;
        }
        comparison = emails ? { emailsPerPack: Number(emails), maxPacks: Number(packs) } : offer.comparison ? null : undefined;
      }
      offerChoices.push({ id: offer.id, fingerprint: offer.fingerprint, ...(comparison !== undefined ? { comparison } : {}) });
      const tax = taxOf(offer);
      const rate = needsRate(offer) ? taxRates[offer.id]?.trim() : undefined;
      const ratePercent = rate ? Number(rate.replace(",", ".")) : undefined;
      if (rate && (!/^\d{1,3}(?:[.,]\d+)?$/.test(rate) || ratePercent === undefined || ratePercent > 100)) {
        refuse(`Enter a tax rate from 0 to 100 for ${plainText(offer.title)}.`);
        return;
      }
      if (tax !== "unsaid" && (offer.tax === "unknown" || ratePercent !== undefined)) {
        costStatements.push({
          kind: "tax",
          offerId: offer.id,
          included: tax === "included",
          ...(ratePercent !== undefined ? { ratePercent } : {}),
        });
      }
      for (const fee of openFees(offer)) {
        const entered = fees[feeKey(offer.id, fee.kind)];
        const paidBy = fee.paidBy === "unknown" ? entered?.paidBy : fee.paidBy;
        const typed = entered?.amount.trim();
        if (!paidBy || paidBy === "unsaid" || (paidBy === "buyer" && !fee.amountKnown && !typed)) continue;
        const amount =
          paidBy === "buyer" && !fee.amountKnown && typed && offer.currency
            ? /^0+(?:[.,]0+)?$/.test(typed)
              ? 0
              : parseAmount(typed, offer.currency)
            : undefined;
        if (paidBy === "buyer" && !fee.amountKnown && amount === undefined) {
          refuse(`Enter the ${plainText(fee.label)} amount for ${plainText(offer.title)} in ${offer.currency ?? "the price currency"}.`);
          return;
        }
        costStatements.push({ kind: "fee", offerId: offer.id, feeKind: fee.kind, paidBy, ...(amount !== undefined ? { amount } : {}) });
      }
    }
    const others = part ? site.statements.filter(({ kind }) => (kind === "fact") !== withPages).length : 0;
    if (costStatements.length + linkStatements.length + added.length + others > MAX_STATEMENTS) {
      refuse(`You can add ${MAX_STATEMENTS} things at most. Each cost answer and each buy link counts as one. Remove some first.`);
      return;
    }
    onSave(
      {
        ...(part ? { part } : {}),
        pages: chosenPages.map(({ url, fingerprint }) => ({ url, fingerprint })),
        offers: offerChoices,
        statements: [...costStatements, ...added, ...linkStatements],
        ...(withPrices && hostedQuoteKey !== (site.hostedQuoteKey === true) ? { hostedQuoteKey } : {}),
      },
      goLive,
    );
  }

  function linkField(key: string, label: ReactNode, help?: string): ReactNode {
    return (
      <Field
        ref={(field) => {
          if (field) linkFields.current.set(key, field);
          else linkFields.current.delete(key);
        }}
        id={key === ALL_PRICES ? "buy-link" : `buy-link-${key}`}
        label={label}
        help={help}
        inputMode="url"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        maxLength={2_000}
        value={links[key] ?? ""}
        error={linkErrors[key]}
        onChange={(event) => {
          setLinks((all) => ({ ...all, [key]: event.target.value }));
          setLinkErrors(({ [key]: _, ...others }) => others);
        }}
      />
    );
  }

  function foundLinks(): ReactNode {
    const now = links[ALL_PRICES]?.trim();
    const others = (site.foundLinks ?? []).filter(({ to }) => to !== now);
    const label = filledIn && plainText(filledIn.label);
    return (
      <>
        {filledIn && now === filledIn.to ? (
          <p className="mt-2 text-note">
            XVOIS filled this in from {label ? `“${label}” on your website` : "your website"}. Check that it is right.
          </p>
        ) : null}
        {others.length > 0 ? (
          <div className="mt-4">
            <p className="text-note text-muted">Found on your website:</p>
            <ul className="mt-2 space-y-2">
              {others.map(({ to, label: text, elsewhere }) => (
                <li key={to}>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="h-auto py-2 text-left break-all whitespace-normal sm:h-auto"
                    onClick={() => {
                      setLinks((all) => ({ ...all, [ALL_PRICES]: to }));
                      setLinkErrors(({ [ALL_PRICES]: _, ...rest }) => rest);
                      linkFields.current.get(ALL_PRICES)?.focus();
                    }}
                  >
                    Use {to}
                  </Button>
                  <p className="mt-1 text-note text-muted">
                    {text ? `“${plainText(text)}”` : "A link without text"}
                    {elsewhere
                      ? `. This is ${to.startsWith("mailto:") ? "an email address at another domain" : "another website"}, so check that it is yours.`
                      : ""}
                  </p>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </>
    );
  }

  /** What is set in the closed part of a price, so nothing that gets approved is hidden. */
  function extrasOf(offer: OfferItem): string {
    const tax = taxes[offer.id] ?? "unsaid";
    const rate = needsRate(offer) && taxRates[offer.id]?.trim();
    const link = links[offer.id]?.trim();
    const emails = offer.comparisonEligible && comparisons[offer.id]?.emails.trim();
    const set = [
      ...(rate ? [`tax added at ${rate}%`] : tax === "unsaid" ? [] : [TAX_TEXT[tax].toLowerCase()]),
      ...openFees(offer).flatMap((fee) => {
        const entered = fees[feeKey(offer.id, fee.kind)];
        if (entered?.paidBy === "seller") return [`${plainText(fee.label)} paid by seller`];
        if (entered?.amount.trim()) return [`${plainText(fee.label)} ${offer.currency} ${entered.amount.trim()}`];
        return entered?.paidBy === "buyer" && fee.amountKnown ? [`${plainText(fee.label)} paid by buyer`] : [];
      }),
      ...(link ? [`buy link ${link}`] : []),
      ...(emails ? [`compared as ${/^\d+$/.test(emails) ? Number(emails).toLocaleString("en-US") : emails} emails`] : []),
    ];
    return set.length > 0 ? `: ${set.join(", ")}` : " (optional)";
  }

  /** The answers that only the owner has. On a wide screen they sit in two columns, and the link takes both. */
  function costsOf(offer: OfferItem): ReactNode {
    const title = plainText(offer.title);
    /** The price is right above, so only a screen reader hears its name again. */
    const named = (text: string, rest = "", hidden = "") => (
      <span>
        {text}
        <span className="sr-only">{` for ${title}${hidden}`}</span>
        {rest}
      </span>
    );
    const typed = comparisons[offer.id] ?? NO_COMPARISON;
    const compare = (change: Partial<ComparisonInput>) => {
      setRefused(null);
      setComparisons((all) => ({ ...all, [offer.id]: { ...(all[offer.id] ?? NO_COMPARISON), ...change } }));
    };
    return (
      <Fold
        summary={
          <>
            Tax and buy link<span className="sr-only"> for {title}</span>
            <span className="font-normal text-muted">{extrasOf(offer)}</span>
          </>
        }
      >
        <div className="mt-1 mb-3 grid items-start gap-x-4 gap-y-6 rounded-control bg-canvas p-4 sm:grid-cols-2 sm:p-6">
          {offer.tax === "unknown" ? (
            <div className="sm:col-span-2">
              <Choices<Tax>
                legend={named("Tax", ", according to you")}
                name={`tax-${offer.id}`}
                value={taxes[offer.id] ?? "unsaid"}
                options={TAX_OPTIONS}
                onChange={(tax) => setTaxes((all) => ({ ...all, [offer.id]: tax }))}
              />
            </div>
          ) : null}
          {needsRate(offer) ? (
            <Field
              id={`tax-rate-${offer.id}`}
              label={named("Tax rate", " (%)")}
              help="Leave this empty if the rate varies or is unknown."
              inputMode="decimal"
              value={taxRates[offer.id] ?? ""}
              onChange={(event) => setTaxRates((all) => ({ ...all, [offer.id]: event.target.value }))}
            />
          ) : null}
          {offer.currency
            ? openFees(offer).map((fee, index) => {
                const key = feeKey(offer.id, fee.kind);
                const entered = fees[key] ?? { paidBy: "unsaid", amount: "" };
                const id = `fee-${offer.id}-${index}`;
                return (
                  <div key={key} className={cn("space-y-3", fee.paidBy === "unknown" && "sm:col-span-2")}>
                    {fee.paidBy === "unknown" ? (
                      <Choices
                        legend={named(plainText(fee.label))}
                        name={id}
                        options={feePayers}
                        value={entered.paidBy}
                        onChange={(paidBy) => setFees((all) => ({ ...all, [key]: { ...entered, paidBy } }))}
                      />
                    ) : null}
                    {(fee.paidBy === "buyer" || entered.paidBy === "buyer") && !fee.amountKnown ? (
                      <Field
                        id={`${id}-amount`}
                        label={named(plainText(fee.label), ` in ${offer.currency}`)}
                        help="For one unit. Leave it empty if the amount varies or is unknown."
                        inputMode="decimal"
                        value={entered.amount}
                        onChange={(event) => setFees((all) => ({ ...all, [key]: { ...entered, amount: event.target.value } }))}
                      />
                    ) : null}
                  </div>
                );
              })
            : null}
          <div className="sm:col-span-2">
            {linkField(offer.id, named("Buy link", " (optional)", " only"), "Leave it empty to use the buy link for all prices.")}
          </div>
          {offer.comparisonEligible ? (
            // biome-ignore lint/a11y/useSemanticElements: a fieldset cannot be a grid in every browser.
            <div
              role="group"
              aria-label={`Email offer comparison for ${title}`}
              className="grid items-start gap-x-4 gap-y-6 border-t pt-6 sm:col-span-2 sm:grid-cols-2"
            >
              <div className="sm:col-span-2">
                <p className="font-medium">Email offer comparison</p>
                <p className="text-note text-muted">Lets buyers compare this pack with packs of other sellers.</p>
              </div>
              <Field
                id={`comparison-emails-${offer.id}`}
                label={named("Emails per pack")}
                inputMode="numeric"
                autoComplete="off"
                value={typed.emails}
                help="Leave it empty to keep this price out of comparison."
                onChange={(event) => compare({ emails: event.target.value })}
              />
              <Field
                id={`comparison-packs-${offer.id}`}
                label={named("Maximum packs per quote")}
                inputMode="numeric"
                autoComplete="off"
                value={typed.packs}
                onChange={(event) => compare({ packs: event.target.value })}
              />
            </div>
          ) : null}
        </div>
      </Fold>
    );
  }

  function markOf(item: PageItem | OfferItem): ReactNode {
    if (changes.changed.has(keyOf(item))) return <Badge variant="attention">Changed</Badge>;
    if (changes.added.has(keyOf(item))) return <Badge>New</Badge>;
    return null;
  }

  const marked =
    guided > 0
      ? new Set((["prices", "pages"] as const).flatMap((name) => (part && part !== name ? [] : [...itemsToCheck(site, name)])))
      : NOTHING;
  const untickedNote = (item: PageItem | OfferItem): ReactNode =>
    marked.has(keyOf(item)) && !isChosen(item) ? (
      <p className="text-copper">Your agent does not use this. Tick it if it is right, then save.</p>
    ) : null;

  /** Shows the earlier text, so the owner sees what is different and not only that something is. */
  function before(item: PageItem | OfferItem): ReactNode {
    const old = changes.changed.get(keyOf(item));
    if (!old) return null;
    let text = "The change is further down on the page.";
    if ("price" in old && "price" in item) {
      text = `Before: ${old.price}. ${TAX_TEXT[old.tax]}.`;
      if (old.quote !== item.quote) text += ` It was read from “${old.quote}”.`;
      if (old.description !== item.description)
        text += old.description ? ` The description was “${old.description}”.` : " It had no description.";
    } else if ("excerpt" in old && "excerpt" in item && old.excerpt !== item.excerpt) text = `Before: ${old.excerpt}`;
    return (
      <p className="break-words text-copper">
        {chosen.has(choiceOf(old)) || old.approved ? "You chose this before it changed. Check it again. " : ""}
        {plainText(text)}
      </p>
    );
  }

  return (
    <InMenu value={part !== undefined}>
      <form
        ref={form}
        noValidate
        onSubmit={(event) => save(event, settingUp)}
        aria-label="What the agent may say"
        className={part ? "space-y-12" : "space-y-8"}
      >
        {problem}
        {changes.removed.length > 0 ? (
          <Notice tone="attention">Not on the website any more: {changes.removed.map((title) => plainText(title)).join(", ")}.</Notice>
        ) : null}

        {withPrices ? (
          <>
            <Part
              title={part ? "On your website" : "Prices"}
              text="Leave a price ticked only when the amount is right. The agent quotes ticked prices and no others."
            >
              {offers.length === 0 ? (
                <p className="text-muted">XVOIS found no price on your website. You can add one below.</p>
              ) : (
                <ul aria-label="Prices" className="divide-y border-y">
                  {offers.map((offer) => (
                    <CheckRow
                      key={offer.id}
                      title={plainText(offer.title)}
                      detail={offer.price}
                      mark={markOf(offer)}
                      checked={offer.approvable && isChosen(offer)}
                      disabled={!offer.approvable}
                      highlight={marked.has(keyOf(offer))}
                      onChange={(on) => choose([offer], on)}
                    >
                      {before(offer)}
                      {untickedNote(offer)}
                      {offer.description ? <p className="break-words text-muted">Description: {plainText(offer.description)}</p> : null}
                      {offer.descriptionWaits ? (
                        <p className="text-copper">Buyers see this price without its description. Save to approve the description too.</p>
                      ) : null}
                      {offer.approvable ? null : (
                        <p className="text-copper">
                          {offer.yearOnly
                            ? "Your website shows this price only for paying a year in advance. Add your monthly price below."
                            : "This price depends on something, so it cannot be approved as one number. Add a price below instead."}
                        </p>
                      )}
                      <p className="text-note break-words text-muted">
                        {offer.approvable ? `${TAX_TEXT[offer.tax]}. ` : ""}
                        Read from &ldquo;{plainText(offer.quote)}&rdquo; on{" "}
                        <SourceLink url={offer.sourceUrl} className="inline break-words" />
                      </p>
                      {offer.approvable && isChosen(offer) ? costsOf(offer) : null}
                    </CheckRow>
                  ))}
                </ul>
              )}
            </Part>

            <Part
              title="Where buyers go on"
              text="Optional. The page of your agent gets a button that leads there. It shows the name of the website, the number or the email address."
            >
              <div className="max-w-measure">
                {linkField(
                  ALL_PRICES,
                  "Buy link for all prices",
                  "The page where people buy or sign up, starting with https://. Or a WhatsApp number such as +62 812 3456 7890, or an email address.",
                )}
                {foundLinks()}
              </div>
            </Part>
          </>
        ) : null}

        {withPages ? (
          <Part
            title={part ? "On your website" : "Pages"}
            text="The agent may quote the pages you tick, word for word."
            action={
              pages.length > 1 ? (
                <Button variant="ghost" size="sm" onClick={() => choose(pages, chosenPages.length < pages.length)}>
                  {chosenPages.length < pages.length ? "Tick all pages" : "Untick all pages"}
                </Button>
              ) : null
            }
          >
            {pages.length === 0 ? (
              <p className="text-muted">XVOIS could read no page. Add the facts that matter below.</p>
            ) : (
              <ul aria-label="Pages" className="divide-y border-y">
                {pages.map((page) => (
                  <CheckRow
                    key={page.url}
                    title={plainText(page.title) || page.url}
                    mark={markOf(page)}
                    highlight={marked.has(keyOf(page))}
                    checked={isChosen(page)}
                    onChange={(on) => choose([page], on)}
                  >
                    {before(page)}
                    {untickedNote(page)}
                    <p className="break-words text-muted">{plainText(page.excerpt)}</p>
                    <p className="text-note text-muted">
                      <SourceLink url={page.url} />
                    </p>
                  </CheckRow>
                ))}
              </ul>
            )}
          </Part>
        ) : null}

        <Fold open={openAdd} summary="Add what your website does not say (optional)">
          <p className="mt-1 mb-3 max-w-measure text-muted">The agent says that this comes from the owner, not from the website.</p>
          {added.length > 0 ? (
            <>
              <h4 ref={addedList} tabIndex={-1} className="font-medium outline-none">
                Added by you
              </h4>
              <ul className="mt-2 mb-6 divide-y border-y">
                {added.map((statement) => (
                  <li key={describeStatement(statement)} className="flex items-center justify-between gap-4 py-2">
                    <span className="min-w-0 break-words">{describeStatement(statement)}</span>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Remove: ${describeStatement(statement)}`}
                      onClick={() => {
                        setAdded((all) => all.filter((item) => item !== statement));
                        (added.length > 1 ? addedList : withPages ? factField : titleField).current?.focus();
                      }}
                    >
                      Remove
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          <div className="max-w-measure space-y-8">
            {withPages ? (
              <Field
                ref={factField}
                id="owner-fact"
                label="A fact"
                autoComplete="off"
                maxLength={500}
                placeholder="We deliver on Sundays too."
                value={fact}
                error={factError}
                onChange={(event) => {
                  setFact(event.target.value);
                  setFactError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  addFact();
                }}
                action={
                  <Button variant="secondary" onClick={addFact}>
                    Add fact
                  </Button>
                }
              />
            ) : null}
            {withPrices ? (
              // biome-ignore lint/a11y/useSemanticElements: a fieldset cannot shrink below its content in every browser.
              <div role="group" aria-label="A price" className="space-y-4">
                <Field
                  ref={titleField}
                  id="owner-price-title"
                  label="A price for"
                  autoComplete="off"
                  maxLength={120}
                  placeholder="Monthly membership"
                  value={price.title}
                  error={priceErrors.title}
                  onChange={(event) => {
                    setPrice({ ...price, title: event.target.value });
                    setPriceErrors({});
                  }}
                />
                <div className="grid grid-cols-2 gap-4">
                  <Field
                    ref={amountField}
                    id="owner-price-amount"
                    label="Amount"
                    inputMode="decimal"
                    autoComplete="off"
                    value={price.amount}
                    error={priceErrors.amount}
                    onChange={(event) => {
                      setPrice({ ...price, amount: event.target.value });
                      setPriceErrors({});
                    }}
                  />
                  <Field
                    ref={currencyField}
                    id="owner-price-currency"
                    label="Currency"
                    autoComplete="off"
                    autoCapitalize="characters"
                    maxLength={3}
                    placeholder="USD"
                    value={price.currency}
                    error={priceErrors.currency}
                    onChange={(event) => {
                      setPrice({ ...price, currency: event.target.value });
                      setPriceErrors({});
                    }}
                  />
                </div>
                <Choices
                  legend="How often"
                  name="owner-price-period"
                  value={price.period}
                  options={[
                    { value: "once", label: "One time" },
                    { value: "month", label: "Per month" },
                    { value: "year", label: "Per year" },
                  ]}
                  onChange={(period: keyof typeof PERIOD_TEXT) => setPrice({ ...price, period })}
                />
                <p role="status" className="min-h-6 text-muted">
                  {typedPrice ? `The agent will say: ${describeStatement(typedPrice)}` : ""}
                </p>
                <Button variant="secondary" onClick={addPrice}>
                  Add price
                </Button>
              </div>
            ) : null}
          </div>
        </Fold>

        {withPrices ? (
          <Part
            title="Quote verification"
            text="Buyers can verify quotes here while your domain proof and approved prices are current. Turn this off to use the public key on your own website."
          >
            <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2">
              <input
                className="mt-0.5 size-5 shrink-0 accent-ink"
                type="checkbox"
                checked={hostedQuoteKey}
                onChange={(event) => setHostedQuoteKey(event.target.checked)}
              />
              <span>Let XVOIS publish my quote verification key</span>
            </label>
          </Part>
        ) : null}

        <div className={part && "mb-1"}>
          {refused ? (
            <Notice ref={refusedNote} tone="danger" role="alert" tabIndex={-1} className="mb-4">
              {refused}
            </Notice>
          ) : null}
          <p className="mb-3 text-muted">
            Chosen: {withPages ? `${chosenPages.length} of ${pages.length} pages, ` : ""}
            {withPrices ? `${chosenOffers.length} of ${offers.length} prices, ` : ""}
            {added.length} added by you.
          </p>
          {settingUp ? (
            <p className="mb-3 max-w-measure text-muted">
              You approve exactly this. When a price or text changes on your website, the agent stops using it until you approve it again.
              You can pause the agent at any time.
            </p>
          ) : null}
        </div>

        {/* The bar sticks to the end of the form, so on a phone the other buttons of the setup come after it and not in it. */}
        <div className={settingUp && !sticks ? "contents sm:flex sm:flex-wrap sm:gap-2" : "contents"}>
          <div
            data-bar={settingUp || sticks ? "" : undefined}
            className={cn(
              "flex flex-wrap items-center gap-2",
              sticks && BAR,
              settingUp && !sticks && "max-sm:sticky max-sm:bottom-0 max-sm:z-10 max-sm:-mx-4 max-sm:border-t max-sm:bg-surface max-sm:p-4",
            )}
          >
            <Button
              type="submit"
              aria-disabled={busy}
              className={cn(settingUp && "max-sm:w-full", guided > 0 && "ring-2 ring-copper ring-offset-2")}
            >
              {busy ? "Saving" : settingUp ? "Approve and go live" : "Save"}
            </Button>
            {onCancel && part ? (
              <Button variant="secondary" onClick={onCancel}>
                Undo changes
              </Button>
            ) : null}
            {part && changed ? <p className="text-note text-muted">Not saved yet.</p> : null}
          </div>
          {settingUp ? (
            <Button variant="secondary" aria-disabled={busy} className="max-sm:mt-2 max-sm:w-full" onClick={(event) => save(event, false)}>
              Save and try it first
            </Button>
          ) : null}
          {onCancel && !part ? (
            <Button variant="secondary" className="max-sm:mt-2 max-sm:w-full" onClick={onCancel}>
              Cancel
            </Button>
          ) : null}
        </div>
      </form>
    </InMenu>
  );
}
