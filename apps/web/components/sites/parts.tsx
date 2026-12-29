"use client";

import type { SiteState } from "@xvois/onboarding/contract";
import { type ReactNode, useEffect, useRef } from "react";
import { Badge, type Tone } from "@/components/ui/badge";
import { TEXT_LINK } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { SitesError, signInPath, webAddress } from "@/lib/sites-client";
import { cn } from "@/lib/utils";

const STATES: Record<SiteState, { label: string; tone: Tone }> = {
  unverified: { label: "Domain not proven", tone: "attention" },
  draft: { label: "Not live yet", tone: "neutral" },
  live: { label: "Live", tone: "success" },
  paused: { label: "Paused", tone: "neutral" },
  held: { label: "Stopped", tone: "attention" },
};

export function StateBadge({ state }: { state: SiteState }) {
  return <Badge variant={STATES[state].tone}>{STATES[state].label}</Badge>;
}

/** An address that came from a website. Anything that is not a web address stays text. */
export function SourceLink({ url, className }: { url: string; className?: string }) {
  const address = webAddress(url);
  if (!address) return <span className={cn("break-all", className)}>{url}</span>;
  return (
    <a
      href={address}
      target="_blank"
      rel="noopener noreferrer nofollow ugc"
      className={cn(TEXT_LINK, "inline-flex min-h-11 items-center break-all sm:min-h-0", className)}
    >
      {address}
      <span className="sr-only"> (opens a new tab)</span>
    </a>
  );
}

/** What went wrong and what to do. It takes the focus, so nobody has to look for it. */
export function Problem({ children, title, focus = true }: { children: ReactNode; title?: string; focus?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  // Only when it appears. Remove the old message before a new try, so the next one takes the focus again.
  useEffect(() => {
    if (focus) ref.current?.querySelector<HTMLElement>("[role=alert]")?.focus();
  }, [focus]);
  return (
    <div ref={ref}>
      <Notice tone="danger" role="alert" tabIndex={-1}>
        {title ? <p className="font-medium">{title}</p> : null}
        <div>{children}</div>
      </Notice>
    </div>
  );
}

export function messageOf(error: unknown): string {
  return error instanceof SitesError ? error.message : "Something went wrong. Try again.";
}

/** The message of a failed call. After the session ended, signing in happens in a new tab, so nothing here is lost. */
export function CallProblem({ error, next, title, focus }: { error: unknown; next: string; title?: string; focus?: boolean }) {
  if (error instanceof SitesError && error.code === "UNAUTHENTICATED") {
    return (
      <Problem title="You are signed out" focus={focus}>
        <a href={signInPath(next)} target="_blank" rel="noopener" className="underline underline-offset-4">
          Sign in again in a new tab
        </a>
        , then come back here and try again. Your choices on this page stay.
      </Problem>
    );
  }
  return (
    <Problem title={title} focus={focus}>
      {messageOf(error)}
    </Problem>
  );
}
