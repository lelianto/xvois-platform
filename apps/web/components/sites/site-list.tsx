"use client";

import type { SiteState, SiteSummary } from "@xvois/onboarding/contract";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { messageOf, Problem, StateBadge } from "@/components/sites/parts";
import { SitePicture } from "@/components/sites/site-picture";
import { Button, buttonVariants } from "@/components/ui/button";
import { listSites, plainText, signInPath, sitePath, SitesError } from "@/lib/sites-client";
import { cn } from "@/lib/utils";

/** What the owner can do next, when the site itself has nothing to report. */
const NEXT: Record<SiteState, string> = {
  unverified: "Next: prove that the domain is yours.",
  draft: "Approve your agent’s content and offers before publishing.",
  live: "Published in the Seller directory.",
  paused: "Answers nobody until you put it live again.",
  held: "Answers nobody. Open it to see why.",
};

/** As many cards of the same width as fit next to the menu, folded or not. One agent alone does not get a giant card. */
const COLUMNS = "repeat(auto-fill, minmax(min(100%, 17rem), 1fr))";

export function SiteList() {
  const router = useRouter();
  const [sites, setSites] = useState<SiteSummary[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setProblem(null);
      try {
        setSites(await listSites(signal));
      } catch (error) {
        if (signal?.aborted) return;
        if (error instanceof SitesError && error.code === "UNAUTHENTICATED") router.replace(signInPath("/sites"));
        else setProblem(messageOf(error));
      }
    },
    [router],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  return (
    <AppShell
      current="/sites"
      place="Your Seller Agents"
      title="Your Seller Agents"
      lead="Review your websites, update approved offers, and publish or pause each agent."
      action={
        sites?.length ? (
          <Link href="/sites/new" className={buttonVariants()}>
            Add a website
          </Link>
        ) : null
      }
    >
      {problem ? (
        <div className="space-y-4">
          <Problem title="Your Seller Agents could not be loaded">{problem}</Problem>
          <Button onClick={() => void load()}>Try again</Button>
        </div>
      ) : sites === null ? (
        <p role="status" className="text-muted">
          Loading your Seller Agents...
        </p>
      ) : sites.length === 0 ? (
        <div>
          <h2 className="text-heading">No agents yet</h2>
          <p className="mt-2 max-w-measure text-muted">
            Preview what an agent can read from your website before you verify your domain and publish it.
          </p>
          <Link href="/sites/new" className={buttonVariants({ className: "mt-6" })}>
            Make your first agent
          </Link>
        </div>
      ) : (
        <ul className="grid gap-4 sm:gap-6" style={{ gridTemplateColumns: COLUMNS }}>
          {sites.map((site) => {
            const name = plainText(site.name);
            return (
              <li key={site.domain}>
                <Link
                  href={sitePath(site.domain)}
                  className="flex h-full flex-col overflow-clip rounded-panel bg-surface shadow-panel transition-colors hover:bg-canvas"
                >
                  <SitePicture domain={site.domain} name={name} />
                  <span className="flex flex-1 flex-col p-4">
                    <span className="truncate font-medium" title={site.domain}>
                      {site.domain}
                    </span>
                    <span className="truncate text-muted" title={name}>
                      {name}
                    </span>
                    <span className="mt-4 block">
                      <StateBadge state={site.state} />
                    </span>
                    {/* A notice says what to do, so it is never cut. */}
                    <span className={cn("mt-2 block min-h-10 text-note", site.notice ? "font-medium text-copper" : "text-muted")}>
                      {site.notice ?? NEXT[site.state]}
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </AppShell>
  );
}
