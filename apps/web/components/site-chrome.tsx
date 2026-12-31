"use client";

import { usePathname } from "next/navigation";
import Link from "next/link";
import { House, MessageCircle, Store } from "lucide-react";
import type { ReactNode } from "react";
import { useBuyerSearch } from "@/components/buyer-search-context";
import { VOIS_CHAT_PATH } from "@/lib/seller-search";
import { hasMobileBuyerNavigation } from "@/lib/site-nav";
import { cn } from "@/lib/utils";

const NAV_ITEM =
  "flex min-h-16 flex-col items-center justify-center gap-1 rounded-control px-2 text-note font-medium text-muted hover:text-ink";

export function SiteChrome({ header, footer, children }: { header: ReactNode; footer: ReactNode; children: ReactNode }) {
  const pathname = usePathname();
  const showSiteNavigation = pathname !== VOIS_CHAT_PATH;
  const search = useBuyerSearch();
  return (
    <>
      {showSiteNavigation ? header : null}
      <div className="flex flex-1 flex-col">{children}</div>
      {showSiteNavigation ? footer : null}
      {search && hasMobileBuyerNavigation(pathname) ? (
        <>
          <div aria-hidden="true" className="box-content h-16 shrink-0 pb-safe-area sm:hidden" />
          <nav aria-label="Buyer navigation" className="fixed inset-x-0 bottom-0 z-30 border-t bg-surface pb-safe-area sm:hidden">
            <div className="grid grid-cols-3">
              <Link
                href="/"
                aria-current={pathname === "/" ? "page" : undefined}
                className={cn(NAV_ITEM, pathname === "/" && "text-teal-ink")}
              >
                <House aria-hidden="true" className="size-5" />
                Home
              </Link>
              <button
                type="button"
                aria-label="Open Vois"
                aria-haspopup="dialog"
                className={cn(NAV_ITEM, "text-teal-ink")}
                onClick={(event) => search.setTrigger(event.currentTarget)}
              >
                <MessageCircle aria-hidden="true" className="size-5" />
                Vois
              </button>
              <a
                href="/agents"
                aria-label="Seller directory"
                aria-current={pathname === "/agents" ? "page" : pathname !== "/" ? "location" : undefined}
                className={cn(NAV_ITEM, pathname !== "/" && "text-teal-ink")}
              >
                <Store aria-hidden="true" className="size-5" />
                Sellers
              </a>
            </div>
          </nav>
        </>
      ) : null}
    </>
  );
}
