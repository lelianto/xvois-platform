import type { Metadata } from "next";
import type { ReactNode } from "react";
import "@fontsource/poppins/latin-600.css";
import "@fontsource-variable/mona-sans/wght.css";
import { SiteChrome } from "@/components/site-chrome";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { BuyerSearchProvider } from "@/components/buyer-search-context";
import { Vois } from "@/components/vois";
import "./globals.css";
import { localToolsEnabled } from "@/lib/local-tools";
import { HOME_COPY } from "@/lib/plain-language";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.XVOIS_PUBLIC_URL || "https://xvois.com"),
  // Each page gives only its own name. The home page and the 404 page are next to this layout, so they write the whole title.
  title: { default: `XVOIS: ${HOME_COPY.promise}`, template: "%s | XVOIS" },
  description: HOME_COPY.detail,
  // For the 404 page. Every other page has its own words and picture for links, from lib/server/share.ts.
  openGraph: { siteName: "XVOIS", type: "website" },
};

/** Every page is rendered per request, because its scripts carry a one-time nonce from proxy.ts. */
export const dynamic = "force-dynamic";

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  const hidden = localToolsEnabled() ? [] : ["/provider", "/actions"];
  return (
    <html lang="en">
      <body className="flex min-h-dvh flex-col antialiased">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-40 focus:rounded-full focus:bg-ink focus:px-6 focus:py-3 focus:font-medium focus:text-surface"
        >
          Skip to the content
        </a>
        <BuyerSearchProvider>
          <SiteChrome header={<SiteHeader />} footer={<SiteFooter hidden={hidden} />}>
            {children}
          </SiteChrome>
          <Vois />
        </BuyerSearchProvider>
      </body>
    </html>
  );
}
