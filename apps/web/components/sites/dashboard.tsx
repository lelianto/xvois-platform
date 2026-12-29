"use client";

import type { SiteState } from "@xvois/onboarding/contract";
import { ChartColumn, FileText, Handshake, LayoutGrid, Link2, type LucideIcon, Settings2, Tag } from "lucide-react";
import { type MouseEvent, type ReactNode, type RefObject, useEffect, useSyncExternalStore } from "react";
import { AppShell } from "@/components/app-shell";
import { sitePath } from "@/lib/sites-client";

/** In the order of the work: what the agent did, what it may say, and who can reach it. */
const GROUPS = [
  [
    { id: "overview", label: "Overview", icon: LayoutGrid },
    { id: "deals", label: "Deals", icon: Handshake },
    { id: "results", label: "Results", icon: ChartColumn },
  ],
  [
    { id: "prices", label: "Prices", icon: Tag },
    { id: "pages", label: "Pages & facts", icon: FileText },
  ],
  [
    { id: "share", label: "Share", icon: Link2 },
    { id: "settings", label: "Settings", icon: Settings2 },
  ],
] as const satisfies ReadonlyArray<ReadonlyArray<{ id: string; label: string; icon: LucideIcon }>>;
const TABS = GROUPS.flat();

export type Tab = (typeof GROUPS)[number][number]["id"];

const MOVED = "xvois:tab";
const readTab = (): Tab => {
  const asked = new URLSearchParams(window.location.search).get("tab");
  return TABS.find(({ id }) => id === asked)?.id ?? "overview";
};
const tabHref = (domain: string, tab: Tab) => `${sitePath(domain)}${tab === "overview" ? "" : `?tab=${tab}`}`;
const onMove = (changed: () => void) => {
  window.addEventListener("popstate", changed);
  window.addEventListener(MOVED, changed);
  return () => {
    window.removeEventListener("popstate", changed);
    window.removeEventListener(MOVED, changed);
  };
};

/** The open menu is in the address, so the back button and a bookmark work. The page itself stays, with all that was typed. */
export function useTab(domain: string): [Tab, (tab: Tab) => void] {
  const tab = useSyncExternalStore(onMove, readTab, () => "overview" as const);
  const go = (next: Tab) => {
    if (next === readTab()) return;
    window.history.pushState(null, "", tabHref(domain, next));
    window.dispatchEvent(new Event(MOVED));
  };
  return [tab, go];
}

/** A link to another menu of the same agent. A click keeps the page and what was typed on it. */
export function TabLink(props: { domain: string; tab: Tab; onTab: (tab: Tab) => void; className?: string; children: ReactNode }) {
  function select(event: MouseEvent) {
    // A new tab or window is the choice of the person.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    props.onTab(props.tab);
  }
  return (
    <a href={tabHref(props.domain, props.tab)} onClick={select} className={props.className}>
      {props.children}
    </a>
  );
}

/** The pages of one agent, in the frame that all pages for owners share. */
export function Dashboard(props: {
  domain: string;
  /** Missing until the agent is loaded. The menu is already there, so nothing moves when it is. */
  state?: SiteState;
  /** The public page of the agent, while it is live. */
  page?: string;
  tab: Tab;
  onTab: (tab: Tab) => void;
  /** False while deals are turned off on this server. */
  deals: boolean;
  /** What waits for the owner, shown as a number in the menu. */
  toCheck?: Partial<Record<Tab, number>>;
  heading: RefObject<HTMLHeadingElement | null>;
  title: string;
  lead: ReactNode;
  /** The one main action of the open menu. */
  action?: ReactNode;
  children: ReactNode;
}) {
  const { domain, tab, toCheck = {} } = props;
  const place = TABS.find(({ id }) => id === tab)?.label ?? "";
  const { state } = props;
  // The menus share one page, so the browser tab would keep its first name. That name can arrive after the page, so this waits
  // for the agent.
  useEffect(() => {
    if (state) document.title = `${place}, ${domain} | XVOIS`;
  }, [place, domain, state]);
  return (
    <AppShell
      agent={{
        domain,
        state,
        page: props.page,
        groups: GROUPS.map((group) =>
          group
            .filter(({ id }) => props.deals || id !== "deals")
            .map((item) => ({
              ...item,
              href: tabHref(domain, item.id),
              current: item.id === tab,
              count: toCheck[item.id] ?? 0,
              onSelect: () => props.onTab(item.id),
            })),
        ),
      }}
      place={place}
      heading={props.heading}
      title={props.title}
      lead={props.lead}
      action={props.action}
    >
      {props.children}
    </AppShell>
  );
}
