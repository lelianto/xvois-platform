import type { Metadata } from "next";
import { Home } from "@/components/home";
import { HOME_COPY } from "@/lib/plain-language";
import { dealsOn } from "@/lib/server/deals";
import { siteJsonLd } from "@/lib/server/discovery";
import { publicUrlFromEnv } from "@/lib/server/platform";
import { shareHome } from "@/lib/server/share";

export function generateMetadata(): Promise<Metadata> {
  const { promise, detail } = HOME_COPY;
  return shareHome({ title: `XVOIS: ${promise}`, shareTitle: promise, description: detail, path: "/" });
}

export default function HomePage() {
  const { detail } = HOME_COPY;
  return (
    <>
      {/* biome-ignore lint/security/noDangerouslySetInnerHtml: this is data, not a program, and siteJsonLd escapes every `<`. */}
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: siteJsonLd(publicUrlFromEnv(), detail) }} />
      <Home deals={dealsOn()} />
    </>
  );
}
