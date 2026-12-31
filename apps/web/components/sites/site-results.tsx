"use client";

import type { ResultCounts, SiteResults as Results } from "@xvois/onboarding/contract";
import { type ReactNode, useEffect, useState } from "react";
import { getResults } from "@/lib/sites-client";
import { UCP_GUIDE } from "@/lib/site-nav";

/** What cannot be known for one of the two is said in words, because a zero would be wrong. */
const ROWS: ReadonlyArray<{ kind: keyof ResultCounts; label: string; page?: string; agent?: string }> = [
  { kind: "questions", label: "Questions" },
  { kind: "unanswered", label: "Questions without a clear answer" },
  { kind: "quotes", label: "Signed quotes" },
  { kind: "linksGiven", label: "Buy link given in an answer", page: "Always shown" },
  { kind: "clicks", label: "Buy link opened, about", agent: "Unknown" },
];

export type LoadedResults = Results | "failed" | null;

/** The numbers of a live or paused agent. The rest of the page works without them. */
export function useResults(domain: string, wanted: boolean): LoadedResults {
  const [results, setResults] = useState<LoadedResults>(null);
  useEffect(() => {
    if (!wanted) return;
    const stop = new AbortController();
    setResults(null);
    getResults(domain, stop.signal).then(setResults, () => {
      if (!stop.signal.aborted) setResults("failed");
    });
    return () => stop.abort();
  }, [domain, wanted]);
  return results;
}

export const noResultsYet = (results: Results) => ROWS.every(({ kind }) => results.page[kind] + results.agent[kind] === 0);

/** One sentence instead of numbers, or undefined when there are numbers to show. */
function sentence(results: LoadedResults): string | undefined {
  if (results === "failed") return "The numbers could not be loaded. Open this page again to see them.";
  if (!results) return "Loading the numbers...";
  return noResultsYet(results) ? "Nobody has asked your agent yet. Share its address, or link to it from your website." : undefined;
}

/** The four numbers that matter most. */
export function ResultsSummary({ results }: { results: LoadedResults }) {
  const text = sentence(results);
  if (text || !results || results === "failed") return <p className="text-muted">{text}</p>;
  const { page, agent } = results;
  const figures = [
    ["Questions", page.questions + agent.questions],
    ["Without a clear answer", page.unanswered + agent.unanswered],
    ["Signed quotes", page.quotes + agent.quotes],
    ["Buy links opened, about", page.clicks],
  ] as const;
  return (
    <dl className="grid grid-cols-2 gap-4 border-y py-4 sm:grid-cols-4">
      {figures.map(([label, value]) => (
        <div key={label} className="flex flex-col-reverse justify-end">
          <dt className="text-muted">{label}</dt>
          <dd className="display text-title">{value.toLocaleString("en-US")}</dd>
        </div>
      ))}
    </dl>
  );
}

function CheckoutResults({ checkout }: { checkout: NonNullable<Results["checkout"]> }) {
  const status = { connected: "Connected to Vois", sandbox: "Sandbox connection", setup_required: "Setup required" };
  return (
    <section aria-label="Checkout" className="mb-6 rounded-panel border p-4">
      <dl className="grid gap-3 sm:grid-cols-2">
        <div>
          <dt className="text-muted">Seller checkout</dt>
          <dd>{status[checkout.status]}</dd>
        </div>
        <div>
          <dt className="text-muted">Verified orders from agents</dt>
          <dd className="tabular-nums">{checkout.verifiedOrders.toLocaleString("en-US")}</dd>
        </div>
      </dl>
      {checkout.status === "setup_required" && (
        <a href={UCP_GUIDE.href} className="mt-3 inline-block underline">
          Connect seller checkout
        </a>
      )}
    </section>
  );
}

/** `share` leads to the addresses of the agent. It shows while there is nothing to count. */
export function SiteResults({ results, share }: { results: LoadedResults; share?: ReactNode }) {
  const text = sentence(results);
  return (
    <>
      {results && results !== "failed" && results.checkout ? <CheckoutResults checkout={results.checkout} /> : null}
      {text || !results || results === "failed" ? (
        <>
          <p>{text}</p>
          {results && results !== "failed" ? <div className="mt-4">{share}</div> : null}
        </>
      ) : (
        <table className="w-full border-y text-left">
          <thead>
            <tr className="border-b text-note text-muted">
              <th scope="col" className="py-2 pr-3 font-medium">
                <span className="sr-only">What</span>
              </th>
              <th scope="col" className="px-3 py-2 text-right font-medium">
                On XVOIS
              </th>
              <th scope="col" className="py-2 pl-3 text-right font-medium">
                Other agents
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {ROWS.map(({ kind, label, page, agent }) => (
              <tr key={kind}>
                <th scope="row" className="py-3 pr-3 font-normal">
                  {label}
                </th>
                <Cell value={results.page[kind]} instead={page} />
                <Cell value={results.agent[kind]} instead={agent} />
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="mt-3 text-note text-muted">
        Robots and your own visits count too. Trying your agent before it is live does not. XVOIS keeps only these numbers, not the
        questions.
      </p>
    </>
  );
}

function Cell({ value, instead }: { value: number; instead?: string }) {
  return (
    <td className="px-3 py-3 text-right tabular-nums last:pr-0">
      {instead ? <span className="text-note text-muted">{instead}</span> : value.toLocaleString("en-US")}
    </td>
  );
}
