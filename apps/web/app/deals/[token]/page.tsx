import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DealView } from "@/components/deals/deal-view";
import { dealsOn } from "@/lib/server/deals";
import { sharePage } from "@/lib/server/share";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The address is a secret, so it goes to no search engine and to no other website. */
export const generateMetadata = (): Promise<Metadata> =>
  sharePage("deal", {
    title: "Your price",
    description: "Open the link to see the price, its terms and who offers it.",
    robots: { index: false, follow: false },
    referrer: "no-referrer",
  });

export default async function DealPage({ params }: { params: Promise<{ token: string }> }) {
  if (!dealsOn()) notFound();
  let token: string;
  try {
    token = decodeURIComponent((await params).token);
  } catch {
    notFound();
  }
  return <DealView token={token} />;
}
