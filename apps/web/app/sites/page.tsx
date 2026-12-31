import type { Metadata } from "next";
import { SiteList } from "@/components/sites/site-list";
import { sharePage } from "@/lib/server/share";

export const generateMetadata = (): Promise<Metadata> =>
  sharePage("your-agents", {
    title: "Your Seller Agents",
    description: "Sign in to review your Seller Agents, update approved prices, and manage who can find them in the seller directory.",
    robots: { index: false },
  });

export default function SitesPage() {
  return <SiteList />;
}
