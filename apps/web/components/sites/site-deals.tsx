"use client";

import type { DealRule, OwnerDeal, OwnerDeals, OwnerDealStep } from "@xvois/onboarding/contract";
import { dealRuleSchema, discountFor } from "@xvois/onboarding/deal-rules";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { Block } from "@/components/app-shell";
import { CallProblem, Problem } from "@/components/sites/parts";
import { Badge, type Tone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { parsePercent, parseQuantity, percentText, perUnitText, periodText, termsText } from "@/lib/deal-text";
import { decideDeal, listDeals, removeDealRule, saveDealRule } from "@/lib/deals-client";
import { formatMoney } from "@/lib/quote-check";
import { plainText, SitesError, sitePath } from "@/lib/sites-client";
import { cn, formatDate } from "@/lib/utils";

/** What the owner fills in lies on a quiet ground, so it stands apart from what the buyer wrote. */
const INSET = "rounded-control bg-canvas p-4 sm:p-6";

export interface LoadedDeals {
  data: OwnerDeals | "failed" | null;
  reload: () => Promise<void>;
}

/** The deals of a live or paused agent. The rest of the page works without them. */
export function useDeals(domain: string, wanted: boolean): LoadedDeals {
  const [data, setData] = useState<LoadedDeals["data"]>(null);
  const load = useCallback(
    (signal?: AbortSignal) =>
      listDeals(domain, signal).then(setData, () => {
        if (!signal?.aborted) setData("failed");
      }),
    [domain],
  );
  useEffect(() => {
    if (!wanted) return;
    const stop = new AbortController();
    setData(null);
    void load(stop.signal);
    return () => stop.abort();
  }, [load, wanted]);
  const reload = useCallback(() => load(), [load]);
  return { data, reload };
}

const isWaiting = ({ status }: OwnerDeal) => status === "asked";
export const waitingDeals = ({ data }: LoadedDeals): number => (data && data !== "failed" ? data.deals.filter(isWaiting).length : 0);

function stateOf({ status, ended }: OwnerDeal): { label: string; tone: Tone } {
  if (status === "won") return { label: "Won", tone: "success" };
  if (status === "accepted") return { label: "Agreed", tone: "success" };
  if (status === "lost") return { label: "Lost", tone: "neutral" };
  if (status === "asked") return { label: "Needs your price", tone: "attention" };
  return ended ? { label: "Ended", tone: "neutral" } : { label: "Price sent", tone: "neutral" };
}

export function SiteDeals({ domain, loaded, live }: { domain: string; loaded: LoadedDeals; live: boolean }) {
  const { data, reload } = loaded;
  if (data === "failed") {
    return (
      <>
        <p className="mb-4">Your deals could not be loaded.</p>
        <Button variant="secondary" onClick={() => void reload()}>
          Try again
        </Button>
      </>
    );
  }
  if (!data) return <p className="text-muted">Loading your deals...</p>;
  const waiting = data.deals.filter(isWaiting);
  const others = data.deals.filter((deal) => !isWaiting(deal));
  const unset = data.rules.length === 0;
  const rules = (
    <Block title="What your agent may give">
      <p className="mb-4 max-w-measure text-muted">
        A buyer gets a lower price only for more units or for a year in advance. The same terms always give the same price. Everything else
        comes to you.
      </p>
      {data.offers.length === 0 ? (
        <p>{live ? "Approve a fixed price first, in Prices." : "Put your agent live to set rules."}</p>
      ) : (
        <ul className="divide-y border-y">
          {data.offers.map((offer, index) => (
            <Rule
              key={offer.offerId}
              domain={domain}
              offer={offer}
              rule={data.rules.find(({ offerId }) => offerId === offer.offerId)}
              // Without any rule, no buyer can ask, so setting the first one is what this page is for.
              main={unset && waiting.length === 0 && index === 0}
              stopped={data.stopped.includes(offer.offerId)}
              reload={reload}
            />
          ))}
        </ul>
      )}
    </Block>
  );
  const list = (deals: OwnerDeal[]) => (
    <ul className="divide-y border-y">
      {deals.map((deal) => (
        <Deal key={deal.id} domain={domain} deal={deal} reload={reload} />
      ))}
    </ul>
  );
  return (
    <>
      {live ? null : (
        <Notice tone="neutral" className="mb-6">
          Buyers can ask for a price only while your agent is live.
        </Notice>
      )}
      {waiting.length > 0 ? <Block title="Waiting for you">{list(waiting)}</Block> : null}
      {unset ? rules : null}
      <Block title={waiting.length > 0 ? "Other requests" : "Requests"}>
        {others.length > 0 ? (
          list(others)
        ) : waiting.length > 0 ? (
          <p className="text-muted">Nothing else.</p>
        ) : (
          <p className="max-w-measure text-muted">
            {data.rules.length > 0
              ? "No requests yet. Buyers can ask on the page of your agent."
              : "No requests yet. Buyers can ask after you set the rules for a price above."}
          </p>
        )}
      </Block>
      {unset ? null : rules}
    </>
  );
}

function Deal({ domain, deal, reload }: { domain: string; deal: OwnerDeal; reload: () => Promise<void> }) {
  const { price, unit, monthly, status, buyer, target } = deal;
  const title = plainText(deal.title);
  const [percent, setPercent] = useState("");
  const [percentError, setPercentError] = useState<string | null>(null);
  const [losing, setLosing] = useState(false);
  const [reason, setReason] = useState("");
  const [link, setLink] = useState("");
  const [linkError, setLinkError] = useState<string | null>(null);
  const [busy, setBusy] = useState<OwnerDealStep["do"] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const state = stateOf(deal);
  const undecided = deal.decidedBy === "nobody";
  const canKeep = undecided || deal.ended !== "changed";

  async function run(step: OwnerDealStep) {
    if (busy) return;
    setBusy(step.do);
    setError(null);
    try {
      await decideDeal(domain, deal.id, step, deal.updatedAt);
      setPercent("");
      setLink("");
      setLosing(false);
      await reload();
    } catch (problem) {
      setError(problem);
      // The buyer was faster, so the owner decides again with the new terms on the page.
      if (problem instanceof SitesError && problem.code === "CONFLICT") await reload();
    } finally {
      setBusy(null);
    }
  }

  const months = monthly && price.payment === "yearly" ? 12 : 1;
  const listed = price.list.amount / (price.quantity * months);
  const bps = parsePercent(percent);
  const preview = typeof bps === "number" ? { ...price.perUnit, amount: listed - Math.floor((listed * bps) / 10_000) } : undefined;

  function offer(event: FormEvent) {
    event.preventDefault();
    if (typeof bps !== "number") {
      setPercentError("Enter a number from 0 to 90, for example 12.5.");
      document.getElementById(`percent-${deal.id}`)?.focus();
      return;
    }
    void run({ do: "offer", discountBps: bps });
  }

  return (
    <li className="space-y-3 py-4">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <p className="font-medium break-words">{title}</p>
          <p className="text-muted">{termsText(price, unit, monthly)}</p>
        </div>
        <Badge variant={state.tone}>{state.label}</Badge>
      </div>
      <p>
        {undecided ? "Listed price " : ""}
        {formatMoney(price.total)} {periodText(price, monthly)}
        {price.discountBps > 0 ? ` (${percentText(price.discountBps)} off)` : ""}
      </p>
      {status === "asked" ? (
        <p>
          {target
            ? `The buyer asks for ${perUnitText(target, unit, monthly)}.`
            : "Your rules do not cover this quantity, so the buyer has no price yet."}
        </p>
      ) : null}
      {status === "asked" && !undecided && deal.ended ? (
        <p>
          {canKeep
            ? "Your earlier price ran out while the buyer waited. If you keep it, it is valid for 7 days again."
            : "Your agent does not offer the earlier price any more, so you cannot keep it."}
        </p>
      ) : null}
      <p className="text-note break-words text-muted">
        {buyer.name ? `${plainText(buyer.name)}, ` : ""}
        {plainText(buyer.contact)} (not checked), {formatDate(deal.createdAt)}
      </p>
      {buyer.note ? <p className="max-w-measure text-note break-words">“{plainText(buyer.note)}”</p> : null}
      {deal.reason ? <p className="text-note text-muted">Reason: {plainText(deal.reason)}</p> : null}

      {status === "asked" ? (
        <form noValidate onSubmit={offer} className={cn(INSET, "max-w-measure space-y-4")}>
          <Field
            id={`percent-${deal.id}`}
            label="Discount in percent"
            inputMode="decimal"
            autoComplete="off"
            value={percent}
            error={percentError}
            help={
              preview
                ? `That is ${perUnitText(preview, unit, monthly)}, valid for 7 days.`
                : "From the listed price. 0 is the listed price."
            }
            onChange={(event) => {
              setPercent(event.target.value);
              setPercentError(null);
            }}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" aria-disabled={busy !== null}>
              {busy === "offer" ? "Sending" : "Offer this price"}
            </Button>
            {canKeep ? (
              <Button variant="secondary" aria-disabled={busy !== null} onClick={() => void run({ do: "keep" })}>
                {undecided ? "Offer the listed price" : "Keep my price"}
              </Button>
            ) : null}
          </div>
        </form>
      ) : null}

      {status === "accepted" ? (
        <form
          noValidate
          className={cn(INSET, "max-w-measure space-y-4")}
          onSubmit={(event) => {
            event.preventDefault();
            const url = link.trim();
            if (url) return void run({ do: "payLink", url });
            setLinkError("Paste the address of the payment page.");
            document.getElementById(`pay-${deal.id}`)?.focus();
          }}
        >
          {deal.payLink ? <p className="break-all">The buyer sees this link: {plainText(deal.payLink)}</p> : null}
          <Field
            id={`pay-${deal.id}`}
            label="Payment link for this deal"
            type="url"
            inputMode="url"
            autoComplete="off"
            value={link}
            error={linkError}
            help={
              price.open.length > 0
                ? `Make it at your payment provider for ${formatMoney(price.total)}, plus the tax or fees that you add. XVOIS does not check the total.`
                : `Make it at your payment provider for exactly ${formatMoney(price.total)}. XVOIS does not check the total.`
            }
            onChange={(event) => {
              setLink(event.target.value);
              setLinkError(null);
            }}
          />
          <p className="text-note">
            The link shows on the page of the deal. XVOIS does not write to the buyer, so tell them that it is there.
          </p>
          <Button type="submit" variant={deal.payLink ? "secondary" : "default"} aria-disabled={busy !== null}>
            {busy === "payLink" ? "Saving" : deal.payLink ? "Replace the link" : "Show the link to the buyer"}
          </Button>
        </form>
      ) : null}

      {status !== "won" && status !== "lost" ? (
        losing ? (
          <form
            noValidate
            className={cn(INSET, "max-w-measure space-y-4")}
            onSubmit={(event) => {
              event.preventDefault();
              void run({ do: "lost", ...(reason.trim() ? { reason: reason.trim() } : {}) });
            }}
          >
            <Field
              id={`reason-${deal.id}`}
              label="Why was it lost? (optional)"
              maxLength={200}
              value={reason}
              help="Only you see this. The buyer cannot agree to the price after this."
              onChange={(event) => setReason(event.target.value)}
            />
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="secondary" aria-disabled={busy !== null}>
                {busy === "lost" ? "Saving" : "Save as lost"}
              </Button>
              <Button variant="ghost" onClick={() => setLosing(false)}>
                Cancel
              </Button>
            </div>
          </form>
        ) : (
          <div className="flex flex-wrap gap-2">
            {status === "accepted" ? (
              <Button
                size="sm"
                variant={deal.payLink ? "default" : "secondary"}
                aria-label={`Mark as won: ${title}`}
                aria-disabled={busy !== null}
                onClick={() => void run({ do: "won" })}
              >
                {busy === "won" ? "Saving" : "Mark as won"}
              </Button>
            ) : null}
            {/* Without a button before it, its text starts where the text above starts. */}
            <Button
              size="sm"
              variant="ghost"
              className={status === "accepted" ? undefined : "-ml-4"}
              aria-label={`Mark as lost: ${title}`}
              onClick={() => setLosing(true)}
            >
              Mark as lost
            </Button>
          </div>
        )
      ) : null}
      {error ? <CallProblem error={error} next={`${sitePath(domain)}?tab=deals`} /> : null}
    </li>
  );
}

const describeRule = ({ unit, volume, yearlyBps, maxDiscountBps, maxQuantity }: DealRule): string =>
  [
    ...volume.map(({ from, discountBps }) => `${percentText(discountBps)} from ${from.toLocaleString("en-US")} × ${unit}`),
    ...(yearlyBps ? [`${percentText(yearlyBps)} for a year in advance`] : []),
    `at most ${percentText(maxDiscountBps)}`,
    `up to ${maxQuantity.toLocaleString("en-US")} × ${unit}`,
  ].join(", ");

function Rule(props: {
  domain: string;
  offer: OwnerDeals["offers"][number];
  rule?: DealRule;
  /** Setting it is the main action of the page. */
  main: boolean;
  stopped: boolean;
  reload: () => Promise<void>;
}) {
  const { domain, offer, rule, stopped, reload } = props;
  const [open, setOpen] = useState(false);
  const title = plainText(offer.title);
  return (
    <li className="space-y-3 py-4">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <p className="font-medium break-words">{title}</p>
          <p className="text-muted">
            {formatMoney(offer.price)}
            {offer.monthly ? " a month" : ""}
          </p>
        </div>
        {open ? null : (
          <Button
            size="sm"
            variant={props.main ? "default" : "secondary"}
            aria-label={`${rule ? "Change" : "Set"} the rules for ${title}`}
            onClick={() => setOpen(true)}
          >
            {rule ? "Change the rules" : "Set the rules"}
          </Button>
        )}
      </div>
      {stopped ? <Notice tone="attention">The price changed, so these rules stopped. Check them and save them again.</Notice> : null}
      {open ? (
        <RuleForm
          domain={domain}
          offer={offer}
          rule={rule}
          onDone={async () => {
            await reload();
            setOpen(false);
          }}
          onCancel={() => setOpen(false)}
        />
      ) : (
        <p className="max-w-measure text-note text-muted">{rule ? describeRule(rule) : "No rules, so buyers cannot ask for a deal."}</p>
      )}
    </li>
  );
}

const asPercent = (bps: number | undefined) => (bps === undefined ? "" : String(bps / 100));

function RuleForm(props: {
  domain: string;
  offer: OwnerDeals["offers"][number];
  rule?: DealRule;
  onDone: () => Promise<void>;
  onCancel: () => void;
}) {
  const { domain, offer, rule } = props;
  const [unit, setUnit] = useState(rule?.unit ?? "");
  const [largest, setLargest] = useState(rule ? String(rule.maxQuantity) : "");
  const [most, setMost] = useState(asPercent(rule?.maxDiscountBps));
  const [yearly, setYearly] = useState(asPercent(rule?.yearlyBps));
  const [steps, setSteps] = useState(() =>
    (rule?.volume ?? []).map(({ from, discountBps }, id) => ({ id, from: String(from), percent: asPercent(discountBps) })),
  );
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const id = (name: string) => `rule-${offer.offerId}-${name}`;

  function build(): DealRule | string {
    if (!unit.trim()) return "Say what one of it is, for example user.";
    const maxQuantity = parseQuantity(largest);
    if (!maxQuantity) return "Enter the largest quantity as a whole number.";
    const volume: DealRule["volume"] = [];
    for (const step of steps) {
      const from = parseQuantity(step.from);
      const discountBps = parsePercent(step.percent);
      if (!from || typeof discountBps !== "number") return "Fill in each quantity discount, or remove it.";
      volume.push({ from, discountBps });
    }
    const yearlyBps = parsePercent(yearly);
    const maxDiscountBps = parsePercent(most);
    if (yearlyBps === "invalid" || typeof maxDiscountBps !== "number") return "Enter each discount as a number, for example 10.";
    const made = dealRuleSchema.safeParse({
      offerId: offer.offerId,
      unit,
      volume,
      ...(yearlyBps ? { yearlyBps } : {}),
      maxDiscountBps,
      maxQuantity,
    });
    if (made.success) return made.data;
    const issue = made.error.issues[0];
    return issue?.code === "custom" || issue?.code === "invalid_format" ? issue.message : "A discount can be from 0.01 to 50 percent.";
  }

  const built = build();
  const bps =
    typeof built === "string" ? 0 : discountFor(built, { quantity: built.maxQuantity, payment: built.yearlyBps ? "yearly" : "monthly" });
  const { amount } = offer.price;
  const lowest = { ...offer.price, amount: amount - Math.floor((amount * bps) / 10_000) };

  async function run(work: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
      await props.onDone();
    } catch (problem) {
      setError(problem);
      setBusy(false);
    }
  }

  return (
    <form
      noValidate
      className={cn(INSET, "space-y-6")}
      onSubmit={(event) => {
        event.preventDefault();
        setWrong(null);
        if (typeof built === "string") setWrong(built);
        else void run(() => saveDealRule(domain, built));
      }}
    >
      <div className="grid items-start gap-x-4 gap-y-6 sm:grid-cols-2">
        <Field
          id={id("unit")}
          label={`What is one ${formatMoney(offer.price)}${offer.monthly ? " a month" : ""} for?`}
          placeholder="user"
          maxLength={30}
          value={unit}
          help="One word, for example user. Check that your price is for one of these and not for a whole team."
          onChange={(event) => setUnit(event.target.value)}
        />
        <Field
          id={id("largest")}
          label="Largest quantity that your agent may price"
          inputMode="numeric"
          value={largest}
          help="A larger request comes to you."
          onChange={(event) => setLargest(event.target.value)}
        />
      </div>
      <div className="space-y-4">
        {steps.map((step, index) => {
          const change = (part: Partial<typeof step>) =>
            setSteps((all) => all.map((item) => (item.id === step.id ? { ...item, ...part } : item)));
          return (
            // biome-ignore lint/a11y/useSemanticElements: a fieldset cannot be a grid in every browser.
            <div
              key={step.id}
              role="group"
              aria-label={`Quantity discount ${index + 1}`}
              className="grid items-start gap-x-4 gap-y-3 border-b pb-4 sm:grid-cols-2 sm:border-0 sm:pb-0"
            >
              <Field
                id={id(`from-${step.id}`)}
                label="From quantity"
                inputMode="numeric"
                value={step.from}
                onChange={(event) => change({ from: event.target.value })}
              />
              <Field
                id={id(`percent-${step.id}`)}
                label="Quantity discount in percent"
                inputMode="decimal"
                value={step.percent}
                onChange={(event) => change({ percent: event.target.value })}
                action={
                  <Button variant="ghost" onClick={() => setSteps((all) => all.filter((item) => item.id !== step.id))}>
                    Remove
                  </Button>
                }
              />
            </div>
          );
        })}
        {steps.length < 5 ? (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => setSteps((all) => [...all, { id: Math.max(-1, ...all.map((item) => item.id)) + 1, from: "", percent: "" }])}
          >
            Add a quantity discount
          </Button>
        ) : null}
      </div>
      <div className="grid items-start gap-x-4 gap-y-6 sm:grid-cols-2">
        {offer.monthly ? (
          <Field
            id={id("yearly")}
            label="Discount for a year in advance, in percent (optional)"
            inputMode="decimal"
            value={yearly}
            help="Leave it empty if you do not sell a year in advance."
            onChange={(event) => setYearly(event.target.value)}
          />
        ) : null}
        <Field
          id={id("most")}
          label="Most that you give, in percent"
          inputMode="decimal"
          value={most}
          help="All discounts together never go above this."
          onChange={(event) => setMost(event.target.value)}
        />
      </div>
      {typeof built === "string" ? null : (
        <p role="status" className="font-medium">
          The lowest price that these rules allow is {perUnitText(lowest, built.unit, offer.monthly)}.
        </p>
      )}
      {wrong ? <Problem>{wrong}</Problem> : null}
      {error ? <CallProblem error={error} next={`${sitePath(domain)}?tab=deals`} /> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" aria-disabled={busy}>
          {busy ? "Saving" : "Save the rules"}
        </Button>
        <Button variant="secondary" onClick={props.onCancel}>
          Cancel
        </Button>
        {rule ? (
          <Button variant="ghost" aria-disabled={busy} onClick={() => void run(() => removeDealRule(domain, offer.offerId))}>
            Stop deals for this price
          </Button>
        ) : null}
      </div>
    </form>
  );
}
