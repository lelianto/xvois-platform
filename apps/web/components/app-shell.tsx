"use client";

import type { SiteState, SiteSummary } from "@xvois/onboarding/contract";
import { Bot, ChevronsUpDown, ExternalLink, type LucideIcon, PanelLeft, UserRound } from "lucide-react";
import Link from "next/link";
import { type MouseEvent, type ReactNode, type RefObject, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { MENU_CURRENT, MENU_QUIET, MENU_ROW, MobileMenuButton, MobileMenuPanel, useMobileMenu } from "@/components/mobile-menu";
import { StateBadge } from "@/components/sites/parts";
import { XvoisLogo, XvoisMark } from "@/components/xvois-mark";
import { ACCOUNT_NAV, MEMBER_NAV } from "@/lib/site-nav";
import { listSites, sitePath } from "@/lib/sites-client";
import { cn } from "@/lib/utils";

const FOLDED = "xvois.menu-folded";
const FOLD_MOVED = "xvois:menu-folded";
/** Where the browser does not allow storage, the menu still folds until the page is closed. */
let foldedHere = false;
const readFolded = () => {
  try {
    return window.localStorage.getItem(FOLDED) === "1";
  } catch {
    return foldedHere;
  }
};
const onFold = (changed: () => void) => {
  window.addEventListener(FOLD_MOVED, changed);
  return () => window.removeEventListener(FOLD_MOVED, changed);
};

/** Remembered in this browser. The server does not know it, so it always sends the wide menu. */
function useFolded(): [boolean, (folded: boolean) => void] {
  const folded = useSyncExternalStore(onFold, readFolded, () => false);
  const change = (next: boolean) => {
    foldedHere = next;
    try {
      window.localStorage.setItem(FOLDED, next ? "1" : "0");
    } catch {}
    window.dispatchEvent(new Event(FOLD_MOVED));
  };
  return [folded, change];
}

/**
 * The only part of the sidebar that scrolls, when the window is too short for all of the menu. The logo, the website and the
 * account stay where they are. It is as wide as the sidebar, so the shadow of the open entry is not cut off.
 */
const SCROLLS = "-mx-4 -my-3 min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3 [scrollbar-width:thin]";

const SQUARE = "relative flex size-11 shrink-0 items-center justify-center rounded-control transition-colors";

export interface MenuItem {
  id: string;
  label: string;
  icon: LucideIcon;
  href: string;
  current: boolean;
  /** What waits for the owner. */
  count: number;
  /** Changes the view without a new page. */
  onSelect: () => void;
}

/** The menu of one agent. `state` is missing until the server has said it. */
export interface AgentMenu {
  domain: string;
  state?: SiteState;
  groups: ReadonlyArray<readonly MenuItem[]>;
  /** The public page of the agent, while it is live. */
  page?: string;
}

/**
 * The frame of every page for owners: the same menu on the left, the content next to it. Below 1024 the menu opens from a
 * button at the top. Without `agent`, the page is about all agents of the person.
 */
export function AppShell(props: {
  agent?: AgentMenu;
  /** The entry of the menu that is open, for the bar on a small screen. */
  place: string;
  current?: "/sites" | "/account";
  title: string;
  lead: ReactNode;
  /** The one main action of the page, next to the title. */
  action?: ReactNode;
  heading?: RefObject<HTMLHeadingElement | null>;
  children: ReactNode;
}) {
  const { agent, place, current, heading } = props;
  const [folded, setFolded] = useFolded();
  const menu = useMobileMenu("64rem");
  const [sitesOpen, setSitesOpen] = useState(false);
  const waiting = agent?.groups.flat().some(({ count }) => count > 0);

  function select(event: MouseEvent, item: MenuItem) {
    // A new tab or window is the choice of the person.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    menu.setOpen(false);
    item.onSelect();
  }

  const nav = (small: boolean) =>
    agent ? (
      <nav aria-label="This agent" className="space-y-2">
        {agent.groups.map((group, index) => (
          <div key={group[0]?.id} className={cn("space-y-1", index > 0 && "border-t pt-2")}>
            {group.map((item) => {
              const { id, label, count, icon: Icon } = item;
              return (
                <a
                  key={id}
                  href={item.href}
                  aria-current={item.current ? "page" : undefined}
                  aria-label={count > 0 ? `${label}, ${count} to check` : small ? label : undefined}
                  title={small ? label : undefined}
                  onClick={(event) => select(event, item)}
                  className={cn(small ? SQUARE : MENU_ROW, item.current ? MENU_CURRENT : MENU_QUIET)}
                >
                  <Icon className="size-5 shrink-0" aria-hidden="true" />
                  {small ? null : label}
                  {count > 0 ? (
                    <span
                      className={cn(
                        "flex h-6 min-w-6 items-center justify-center rounded-full bg-copper px-1 text-note text-surface",
                        small ? "absolute -top-1 -right-1" : "ml-auto",
                      )}
                    >
                      {count}
                    </span>
                  ) : null}
                </a>
              );
            })}
          </div>
        ))}
      </nav>
    ) : null;

  const elsewhere = (small: boolean) => {
    const content = (label: string, Icon: LucideIcon) => (
      <>
        <Icon className="size-5 shrink-0" aria-hidden="true" />
        {small ? null : label}
      </>
    );
    const link = (label: string, isCurrent: boolean) => ({
      "aria-label": small ? label : undefined,
      title: small ? label : undefined,
      "aria-current": isCurrent ? ("page" as const) : undefined,
      className: cn(small ? SQUARE : MENU_ROW, isCurrent ? MENU_CURRENT : MENU_QUIET),
    });
    return (
      <nav aria-label="Your account" className="mt-auto space-y-1 border-t pt-2">
        {agent?.page ? (
          <a href={agent.page} {...link("Open the agent's page", false)}>
            {content("Open the agent's page", ExternalLink)}
          </a>
        ) : null}
        {[
          { ...MEMBER_NAV, icon: Bot },
          { ...ACCOUNT_NAV, icon: UserRound },
        ].map(({ href, label, icon }) => (
          <Link key={href} href={href} onClick={() => menu.setOpen(false)} {...link(label, href === current)}>
            {content(label, icon)}
          </Link>
        ))}
      </nav>
    );
  };

  const switcher = <Switcher agent={agent} open={sitesOpen} onOpen={setSitesOpen} />;
  const foldLabel = folded ? "Expand the menu" : "Collapse the menu";
  const fold = (
    <button
      type="button"
      aria-label={foldLabel}
      title={foldLabel}
      aria-expanded={!folded}
      onClick={() => {
        setSitesOpen(false);
        setFolded(!folded);
      }}
      className={cn(SQUARE, MENU_QUIET)}
    >
      <PanelLeft className="size-5" aria-hidden="true" />
    </button>
  );

  return (
    // `data-app` takes the bar and the footer of the public pages away, see globals.css.
    <div data-app="" className="flex flex-1 flex-col lg:flex-row">
      <header className="sticky top-0 z-30 flex h-16 shrink-0 items-center justify-between gap-2 border-b bg-surface px-4 lg:hidden">
        <Link href="/" className="inline-flex h-11 shrink-0 items-center rounded-full">
          <XvoisLogo compact />
        </Link>
        <MobileMenuButton menu={menu} controls="app-menu" dot={waiting} className="min-w-0">
          {agent ? (
            <span className="min-w-0 text-left text-note">
              <span className="block truncate text-muted">{agent.domain}</span> <span className="block truncate">{place}</span>
            </span>
          ) : (
            <span className="truncate">{place}</span>
          )}
        </MobileMenuButton>
      </header>
      {menu.open ? (
        <MobileMenuPanel id="app-menu" className="lg:hidden">
          {switcher}
          {nav(false)}
          {elsewhere(false)}
        </MobileMenuPanel>
      ) : null}

      <aside
        aria-label="Menu"
        className={cn("sticky top-0 hidden h-dvh shrink-0 flex-col gap-6 bg-canvas p-4 lg:flex", folded ? "w-20 items-center" : "w-64")}
      >
        {folded ? (
          <>
            <Link href="/" aria-label="XVOIS" className={SQUARE}>
              <XvoisMark width={36} />
            </Link>
            {fold}
            <div className={cn(SCROLLS, "flex flex-col items-center self-stretch")}>{nav(true)}</div>
            {elsewhere(true)}
          </>
        ) : (
          <>
            <div className="flex items-center justify-between">
              <Link href="/" className="inline-flex h-11 items-center rounded-full">
                <XvoisLogo />
              </Link>
              {fold}
            </div>
            {switcher}
            <div className={SCROLLS}>{nav(false)}</div>
            {elsewhere(false)}
          </>
        )}
      </aside>

      {/* Behind the open menu nothing may take the focus. */}
      <main id="main" inert={menu.open} className="min-w-0 flex-1 px-4 pt-8 pb-16 sm:px-8 lg:px-16 lg:pt-12">
        <div className="max-w-app">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
            <div className="min-w-0">
              <h1 ref={heading} tabIndex={-1} className="display text-title outline-none">
                {props.title}
              </h1>
              <p className="mt-2 max-w-measure break-words text-muted">{props.lead}</p>
            </div>
            {props.action ? <div className="shrink-0 sm:pt-2">{props.action}</div> : null}
          </div>
          <div className="mt-8">{props.children}</div>
        </div>
      </main>
    </div>
  );
}

/** Which agent the page is about, and the way to another one. */
function Switcher(props: { agent?: AgentMenu; open: boolean; onOpen: (open: boolean) => void }) {
  const { agent, open, onOpen } = props;
  const domain = agent?.domain;
  const [sites, setSites] = useState<SiteSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const others = sites?.filter((site) => site.domain !== domain) ?? [];

  useEffect(() => {
    if (!open) return;
    const stop = new AbortController();
    setFailed(false);
    listSites(stop.signal).then(setSites, () => !stop.signal.aborted && setFailed(true));
    return () => stop.abort();
  }, [open]);

  // Next to the page the list covers the menu, so it goes away with Escape and with a click next to it. In the menu of a small
  // screen it covers nothing, and closing it would move the entry below it away from the finger.
  useEffect(() => {
    if (!open || !window.matchMedia?.("(min-width: 64rem)").matches) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !box.current?.contains(event.target)) onOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      onOpen(false);
      button.current?.focus();
    };
    window.addEventListener("pointerdown", outside);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("pointerdown", outside);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [open, onOpen]);

  return (
    <div ref={box} className="relative shrink-0">
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        onClick={() => onOpen(!open)}
        className="flex min-h-11 w-full items-center gap-3 rounded-control bg-surface px-3 py-2 text-left shadow-panel"
      >
        <span className="min-w-0 flex-1 space-y-1">
          <span className="block font-medium break-words">
            {domain ?? "All agents"}
            <span className="sr-only">, change the website</span>
          </span>
          {/* Keeps the place of the state until it is known, so the menu below does not move. */}
          {agent ? agent.state ? <StateBadge state={agent.state} /> : <span className="block h-6" /> : null}
        </span>
        <ChevronsUpDown className="size-5 shrink-0 text-muted" aria-hidden="true" />
      </button>
      {open ? (
        // Next to the page it lies over the menu, so opening it moves nothing. In the menu of a small screen it has its own place.
        <ul
          aria-label="Your websites"
          className="mt-2 rounded-control bg-surface p-1 shadow-panel lg:absolute lg:inset-x-0 lg:top-full lg:z-10 lg:max-h-80 lg:overflow-y-auto lg:overscroll-contain lg:[scrollbar-width:thin]"
        >
          {others.map((site) => (
            <li key={site.domain}>
              <Link href={sitePath(site.domain)} onClick={() => onOpen(false)} className={cn(MENU_ROW, "justify-between hover:bg-canvas")}>
                <span className="min-w-0 break-words">{site.domain}</span>
                {site.notice ? (
                  <span className="size-2 shrink-0 rounded-full bg-copper">
                    <span className="sr-only">needs you</span>
                  </span>
                ) : null}
              </Link>
            </li>
          ))}
          {failed ? <li className="px-3 py-2 text-note text-muted">Your websites could not be loaded.</li> : null}
          <li>
            <Link href="/sites/new" onClick={() => onOpen(false)} className={cn(MENU_ROW, MENU_QUIET)}>
              Add a website
            </Link>
          </li>
        </ul>
      ) : null}
    </div>
  );
}

/** A part of a page in this frame. With an `id` it is a landmark that a screen reader can jump to. */
export function Block(props: { id?: string; title: string; description?: ReactNode; children: ReactNode }) {
  const { id } = props;
  return (
    <section aria-labelledby={id} className="mt-12 first:mt-0">
      <h2 id={id} className="text-heading">
        {props.title}
      </h2>
      {props.description ? <p className="mt-2 max-w-measure text-muted">{props.description}</p> : null}
      <div className="mt-4">{props.children}</div>
    </section>
  );
}
