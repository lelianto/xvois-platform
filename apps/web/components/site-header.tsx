"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { useSession } from "@/components/account/session";
import { PageContainer } from "@/components/page-container";
import { XvoisLogo } from "@/components/xvois-mark";
import { hasMobileBuyerNavigation, HEADER_NAV, isCurrentPath, MEMBER_NAV, type NavItem, SIGN_IN_NAV } from "@/lib/site-nav";
import { cn } from "@/lib/utils";

const LINK =
  "inline-flex h-11 items-center justify-center rounded-full px-3 text-note font-medium whitespace-nowrap transition-colors sm:h-9 sm:text-body";

/** The directory and the session action fit on the same bar on every public page. */
export function SiteHeader() {
  const pathname = usePathname();
  const session = useSession();
  const [floating, setFloating] = useState(false);

  useEffect(() => {
    const update = () => setFloating(window.scrollY > 16);
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, []);

  const known = session.status !== "loading";
  const member = session.status === "ready" && Boolean(session.info.account);
  // Without any way to sign in there is nothing to offer here. When the check fails, the sign-in page explains it.
  const canSignIn = session.status !== "ready" || session.info.methods.google || session.info.methods.email;

  const link = (item: NavItem) => {
    const current = isCurrentPath(pathname, item.href);
    const Anchor = item.fullLoad ? "a" : Link;
    return (
      <Anchor
        key={item.href}
        href={item.href}
        aria-current={current ? "page" : undefined}
        className={cn(
          LINK,
          current ? "bg-ink/6 text-ink" : "text-muted hover:text-ink",
          item.href === "/agents" && hasMobileBuyerNavigation(pathname) && "max-sm:hidden",
        )}
      >
        {item.label}
      </Anchor>
    );
  };
  return (
    <header className="pointer-events-none sticky top-0 z-30 shrink-0">
      <PageContainer
        className={cn(
          "pointer-events-auto flex h-16 items-center gap-2 rounded-b-panel sm:gap-6 motion-safe:transition-[max-width,background-color,box-shadow] motion-safe:duration-move ease-out",
          floating && "max-w-bar bg-surface/90 shadow-panel backdrop-blur-lg",
        )}
      >
        <Link href="/" className="inline-flex h-11 shrink-0 items-center rounded-full">
          <XvoisLogo />
        </Link>
        <nav aria-label="Primary" className="flex min-w-0 flex-1 items-center justify-end gap-1">
          {HEADER_NAV.map(link)}
          {known && (member ? link(MEMBER_NAV) : canSignIn ? link(SIGN_IN_NAV) : null)}
        </nav>
      </PageContainer>
    </header>
  );
}
