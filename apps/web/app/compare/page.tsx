import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { OfferComparison } from "@/components/offer-comparison";
import { offerComparisonPilot } from "@/lib/offer-comparison-pilot";
import { sharePage } from "@/lib/server/share";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const generateMetadata = (): Promise<Metadata> =>
  sharePage("compare", {
    title: "Compare email sending offers",
    description: "Compare what email sending costs at two sellers, by quantity and terms.",
    robots: { index: false, follow: false },
  });

export default function ComparePage() {
  if (!offerComparisonPilot(process.env.XVOIS_OFFER_COMPARISON_PILOT)) notFound();
  return <OfferComparison />;
}
