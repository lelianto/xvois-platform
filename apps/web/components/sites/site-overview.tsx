"use client";

import type { ContentPart, SiteDetails } from "@xvois/onboarding/contract";
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { Block } from "@/components/app-shell";
import { type Tab, TabLink } from "@/components/sites/dashboard";
import type { LoadedDeals } from "@/components/sites/site-deals";
import { type LoadedResults, noResultsYet, ResultsSummary } from "@/components/sites/site-results";
import { Button, buttonVariants } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { formatDate } from "@/lib/utils";

const count = (amount: number, one: string, many: string) => `${amount.toLocaleString("en-US")} ${amount === 1 ? one : many}`;

type Go = (tab: Tab) => void;

/** A line that leads to another menu of the same agent. The whole line is the target. */
function Row(props: { domain: string; tab: Tab; title: string; text: ReactNode; onTab: Go }) {
  return (
    <li>
      <TabLink
        domain={props.domain}
        tab={props.tab}
        onTab={props.onTab}
        className="flex items-center gap-4 rounded-control bg-surface px-4 py-3 shadow-panel transition-colors hover:bg-canvas"
      >
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{props.title}</span> <span className="block break-words text-muted">{props.text}</span>
        </span>
        <ChevronRight className="size-5 shrink-0 text-muted" aria-hidden="true" />
      </TabLink>
    </li>
  );
}

/** What waits for the owner, the most urgent first. Its first button is the main action of the page. */
export function Waiting(props: {
  site: SiteDetails;
  /** How many buyers wait for a price. */
  deals: number;
  onCheck: (part: ContentPart) => void;
  onTab: Go;
}) {
  const { site, deals } = props;
  /** The notice speaks about one part. The other one can wait as well. */
  const others = (["prices", "pages"] as const).filter((part) => part !== site.noticeAction && site.toCheck[part] > 0);
  if (!site.notice && !hasTask(site, deals)) return null;
  return (
    <div className="mb-8 space-y-2">
      {site.notice ? (
        <Notice tone="attention">
          <p>{site.notice}</p>
          {site.noticeAction ? (
            <Button className="mt-3" onClick={() => props.onCheck(site.noticeAction ?? "prices")}>
              Check and approve
            </Button>
          ) : null}
        </Notice>
      ) : null}
      {deals > 0 ? (
        <Notice tone="attention">
          <p>{count(deals, "buyer waits", "buyers wait")} for a price from you.</p>
          <TabLink
            domain={site.domain}
            tab="deals"
            onTab={props.onTab}
            className={buttonVariants({ variant: site.noticeAction ? "secondary" : "default", className: "mt-3" })}
          >
            See the requests
          </TabLink>
        </Notice>
      ) : null}
      {others.map((part, index) => (
        <Notice key={part} tone="attention">
          <p>
            {part === "prices"
              ? count(site.toCheck.prices, "price waits", "prices wait")
              : count(site.toCheck.pages, "page waits", "pages wait")}{" "}
            for your approval.
          </p>
          <Button
            variant={site.noticeAction || deals > 0 || index > 0 ? "secondary" : "default"}
            className="mt-3"
            onClick={() => props.onCheck(part)}
          >
            Check the {part}
          </Button>
        </Notice>
      ))}
    </div>
  );
}

/** True when something waits that the owner can settle with a button. A notice can also only tell something. */
export const hasTask = (site: SiteDetails, deals: number): boolean =>
  Boolean(site.noticeAction) || deals > 0 || site.toCheck.prices + site.toCheck.pages > 0;

/** How the agent is doing: what it lacks, what it did, and what it may say. All of it is data that the page already has. */
export function Overview(props: { site: SiteDetails; results: LoadedResults; deals?: LoadedDeals; updates: ReactNode; onTab: Go }) {
  const { site, results, deals, onTab } = props;
  const { domain, statements } = site;
  const pages = site.pages.filter((page) => page.approved).length;
  const offers = site.offers.filter((offer) => offer.approved).length;
  const ownPrices = statements.filter(({ kind }) => kind === "price").length;
  const facts = statements.filter(({ kind }) => kind === "fact").length;
  const row = { domain, onTab };

  const hasPrice = offers + ownPrices > 0;
  const loaded = deals?.data && deals.data !== "failed" ? deals.data : undefined;
  const lacks = [
    hasPrice ? null : <Row key="price" {...row} tab="prices" title="Add a price" text="Without one, your agent cannot give a quote." />,
    hasPrice && !statements.some(({ kind }) => kind === "link") ? (
      <Row
        key="link"
        {...row}
        tab="prices"
        title="Say where people can buy"
        text="Your agent gives prices, but no link to a page, a number or an email address."
      />
    ) : null,
    loaded && loaded.offers.length > 0 && loaded.rules.length === 0 ? (
      <Row
        key="rules"
        {...row}
        tab="deals"
        title="Set the rules for deals"
        text="Then buyers can ask for a price for more units or for a year."
      />
    ) : null,
  ].filter((item) => item !== null);

  return (
    <>
      {lacks.length > 0 ? (
        <Block title="What is still missing">
          <ul className="space-y-2">{lacks}</ul>
        </Block>
      ) : null}
      {props.updates}
      <Block title="Last 30 days">
        <ResultsSummary results={results} />
        {results && results !== "failed" ? (
          <TabLink
            {...row}
            tab={noResultsYet(results) ? "share" : "results"}
            className={buttonVariants({ variant: "secondary", size: "sm", className: "mt-4" })}
          >
            {noResultsYet(results) ? "Share your agent" : "See all numbers"}
          </TabLink>
        ) : null}
      </Block>
      <Block title="What it may say">
        <ul className="space-y-2">
          <Row
            {...row}
            tab="prices"
            title="Prices"
            text={`${offers} of ${count(site.offers.length, "price", "prices")} from your website, ${ownPrices} added by you`}
          />
          <Row
            {...row}
            tab="pages"
            title="Pages & facts"
            text={`${pages} of ${count(site.pages.length, "page", "pages")} from your website, ${count(facts, "fact", "facts")} added by you`}
          />
        </ul>
        {site.approvedUntil ? (
          <p className="mt-3 max-w-measure text-note text-muted">
            Your approval holds until {formatDate(site.approvedUntil)}, as long as the website stays the same.
          </p>
        ) : null}
      </Block>
    </>
  );
}
