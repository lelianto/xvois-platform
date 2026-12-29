"use client";

import type { SiteDetails } from "@xvois/onboarding/contract";
import type { ReactNode } from "react";
import { Block } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { formatDate } from "@/lib/utils";

/** How fresh the website data is, one button to update it now, and one that lets XVOIS do it each day. */
export function SiteUpdates(props: {
  site: SiteDetails;
  /** What runs now. Only one thing runs at a time, so both buttons rest meanwhile. */
  busy: boolean;
  reading: boolean;
  problem: ReactNode;
  onUpdate: () => void;
  onAutomatic: (on: boolean) => void;
}) {
  const { site, busy, reading } = props;
  return (
    <Block title="Website data">
      {props.problem}
      <div className="divide-y rounded-control bg-surface px-4 shadow-panel">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 py-4">
          <div className="min-w-0">
            <p className="font-medium">
              {site.manual ? "The website has not been read yet." : `Last updated on ${formatDate(site.readAt)}.`}
            </p>
            <p className="mt-1 max-w-measure text-note text-muted">Prices and pages that changed wait for your approval first.</p>
          </div>
          <Button variant="secondary" size="sm" aria-disabled={busy} onClick={props.onUpdate}>
            {reading ? "Updating" : "Update now"}
          </Button>
        </div>
        <div className="py-4">
          <Switch
            label="Automatic updates"
            help={
              site.automaticUpdates
                ? "XVOIS reads your website once a day."
                : "XVOIS does not read your website each day. After 7 days without an update, your agent stops using its prices and pages."
            }
            checked={site.automaticUpdates}
            busy={busy}
            onChange={props.onAutomatic}
          />
        </div>
      </div>
    </Block>
  );
}
