import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ConfirmedSiteManager } from "@/components/sites/confirmed-site-manager";
import { dealsOn } from "@/lib/server/deals";
import { sharePage } from "@/lib/server/share";

export const generateMetadata = (): Promise<Metadata> =>
  sharePage("your-agents", {
    title: "Your agent",
    description: "See what this agent did and change what it may say. Only its owner can open this page.",
    robots: { index: false },
  });

export default async function SitePage({ params }: { params: Promise<{ domain: string }> }) {
  let domain: string;
  try {
    domain = decodeURIComponent((await params).domain).toLowerCase();
  } catch {
    notFound();
  }
  return <ConfirmedSiteManager domain={domain} deals={dealsOn()} />;
}
