"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useSession } from "@/components/account/session";
import { MENU_CURRENT, MENU_QUIET, MENU_ROW, MobileMenuButton, MobileMenuPanel, useMobileMenu } from "@/components/mobile-menu";
import { PageContainer } from "@/components/page-container";
import { buttonVariants } from "@/components/ui/button";
import { XvoisLogo } from "@/components/xvois-mark";
import { sellerOfQuotePath } from "@/lib/quote-path";
import { ACCOUNT_NAV, HEADER_NAV, isCurrentPath, MEMBER_NAV, type NavItem, SIGN_IN_NAV, START_NAV, visibleNav } from "@/lib/site-nav";
import { cn } from "@/lib/utils";

const LINK =
  "inline-flex h-11 items-center justify-center rounded-full px-3 text-note font-medium whitespace-nowrap transition-colors sm:h-9 sm:text-body";

/** On these pages people are already making an agent or signing in, and a second start would throw that away. */
const isTask = (pathname: string | null) => ["/sites", "/signin", "/oauth"].some((path) => isCurrentPath(pathname, path));

/**
 * The same bar on every public page, always in reach. At the top it is part of the page. After scrolling it narrows to a
 * tray that hangs from the top edge. Its height never changes, so the page below does not move.
 * What depends on the session is at the end of the bar, so it can come in later and move nothing.
 * `hidden` lists pages this deployment has switched off.
 */
export function SiteHeader({ hidden = [] }: { hidden?: readonly string[] }) {
  const pathname = usePathname();
  const session = useSession();
  const menu = useMobileMenu("40rem");
  const { open, setOpen } = menu;
  const [floating, setFloating] = useState(false);
  const bar = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const update = () => setFloating(window.scrollY > 16);
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, []);

  useEffect(() => {
    if (!open) return;
    // Behind the open menu nothing may take the focus.
    const header = bar.current?.closest("header");
    const behind = [...(header?.parentElement?.children ?? [])].filter((element) => element !== header && !element.hasAttribute("inert"));
    for (const element of behind) element.setAttribute("inert", "");
    return () => {
      for (const element of behind) element.removeAttribute("inert");
    };
  }, [open]);

  const known = session.status !== "loading";
  const member = session.status === "ready" && Boolean(session.info.account);
  // Without any way to sign in there is nothing to offer here. When the check fails, the sign-in page explains it.
  const canSignIn = session.status !== "ready" || session.info.methods.google || session.info.methods.email;
  const start = !isTask(pathname);

  // The quote page of a seller has its own address, but it is still where "Get a quote" leads.
  const isCurrent = ({ href }: NavItem) =>
    isCurrentPath(pathname, href) || (href === "/quote-desk" && sellerOfQuotePath(pathname ?? "") !== undefined);
  const link = (item: NavItem, look: (current: boolean) => string) => {
    const current = isCurrent(item);
    const Anchor = item.fullLoad ? "a" : Link;
    return (
      <Anchor
        key={item.href}
        href={item.href}
        aria-current={current ? "page" : undefined}
        onClick={() => setOpen(false)}
        className={look(current)}
      >
        {item.label}
      </Anchor>
    );
  };
  const inBar = (className?: string) => (current: boolean) =>
    cn(LINK, current ? "bg-ink/6 text-ink" : "text-muted hover:text-ink", className);
  const inMenu = (current: boolean) => cn(MENU_ROW, current ? MENU_CURRENT : MENU_QUIET);

  return (
    <header className="pointer-events-none sticky top-0 z-30 shrink-0">
      <PageContainer
        ref={bar}
        className={cn(
          "pointer-events-auto flex h-16 items-center gap-2 rounded-b-panel transition-[max-width,background-color,box-shadow] duration-move ease-out sm:gap-6",
          floating && "max-w-bar bg-surface/90 shadow-panel backdrop-blur-lg",
          open && "rounded-none bg-surface shadow-panel",
        )}
      >
        <Link href="/" onClick={() => setOpen(false)} className="inline-flex h-11 shrink-0 items-center rounded-full">
          <XvoisLogo />
        </Link>
        <nav aria-label="Primary" className="flex min-w-0 flex-1 items-center justify-end gap-1 sm:justify-between">
          <div className="hidden gap-1 sm:flex">
            {visibleNav(HEADER_NAV, hidden).map((item) => link(item, inBar(item.wide && (floating ? "hidden" : "max-lg:hidden"))))}
          </div>
          {known ? (
            <div className="flex items-center gap-1">
              {member ? link(MEMBER_NAV, inBar()) : canSignIn ? link(SIGN_IN_NAV, inBar()) : null}
              {!member && canSignIn && start
                ? link(START_NAV, () => buttonVariants({ variant: "secondary", size: "sm", className: "max-sm:hidden" }))
                : null}
            </div>
          ) : null}
        </nav>
        <MobileMenuButton menu={menu} controls="site-menu" className="-mr-3 sm:hidden" />
      </PageContainer>
      {open ? (
        <MobileMenuPanel id="site-menu" className="pointer-events-auto sm:hidden">
          <nav aria-label="Menu" className="space-y-1">
            {visibleNav(HEADER_NAV, hidden)
              .filter((item) => !item.wide)
              .map((item) => link(item, inMenu))}
            {canSignIn ? link(START_NAV, inMenu) : null}
            {member ? [MEMBER_NAV, ACCOUNT_NAV].map((item) => link(item, inMenu)) : canSignIn ? link(SIGN_IN_NAV, inMenu) : null}
          </nav>
        </MobileMenuPanel>
      ) : null}
    </header>
  );
}
