import type { Metadata } from "next";
import { SiteList } from "@/components/sites/site-list";
import { sharePage } from "@/lib/server/share";

export const generateMetadata = (): Promise<Metadata> =>
  sharePage("your-agents", {
    title: "Your agents",
    description: "See what your agents did and change what they may say. Sign in to open this page.",
    robots: { index: false },
  });

export default function SitesPage() {
  return <SiteList />;
}
