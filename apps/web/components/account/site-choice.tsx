"use client";

import { useId } from "react";
import { CheckList } from "@/components/account/parts";
import { Choices } from "@/components/ui/choices";

export interface SiteOption {
  domain: string;
  name: string;
}

export interface SitePick {
  mode: "some" | "all";
  domains: string[];
}

/** Starts with the smallest right that makes sense: one site is already chosen, of several none is. */
export function firstPick(sites: readonly SiteOption[]): SitePick {
  if (sites.length === 0) return { mode: "all", domains: [] };
  return { mode: "some", domains: sites.length === 1 ? sites.map((site) => site.domain) : [] };
}

export const pickedDomains = (pick: SitePick): "all" | string[] => (pick.mode === "all" ? "all" : pick.domains);
export const nothingPicked = (pick: SitePick) => pick.mode === "some" && pick.domains.length === 0;
export const PICK_A_SITE = "Choose at least one site, or choose all sites.";

export function SiteChoice(props: {
  sites: readonly SiteOption[];
  pick: SitePick;
  onChange: (pick: SitePick) => void;
  error?: string | null;
}) {
  const id = useId();
  if (props.sites.length === 0) {
    return (
      <div>
        <p className="font-medium">On which sites</p>
        <p className="mt-1 text-muted">You have no sites yet. The access will cover the sites you add later.</p>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <Choices
        legend="On which sites"
        name={`${id}-mode`}
        value={props.pick.mode}
        options={[
          { value: "some", label: "Only sites I choose" },
          { value: "all", label: "All my sites" },
        ]}
        onChange={(mode) => props.onChange({ ...props.pick, mode })}
      />
      {props.pick.mode === "all" ? (
        <p className="text-note text-muted">This includes sites that you add later.</p>
      ) : (
        <CheckList
          legend="Your sites"
          options={props.sites.map((site) => ({ value: site.domain, label: site.name, detail: site.domain }))}
          value={props.pick.domains}
          onChange={(domains) => props.onChange({ ...props.pick, domains })}
          error={props.error}
          errorId={`${id}-error`}
        />
      )}
    </div>
  );
}
