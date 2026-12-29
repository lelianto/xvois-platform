"use client";

import { useStepUp } from "@/components/account/step-up";
import { SiteManager } from "@/components/sites/site-manager";

/** The page of one site, with the question "is it you?" before a step that cannot be undone. */
export function ConfirmedSiteManager({ domain, deals }: { domain: string; deals?: boolean }) {
  const { run, dialog } = useStepUp();
  return (
    <>
      <SiteManager domain={domain} deals={deals} stepUp={run} />
      {dialog}
    </>
  );
}
