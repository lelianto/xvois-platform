import type { Metadata } from "next";
import { SellerSearch } from "@/components/seller-search";
import { offerComparisonPilot } from "@/lib/offer-comparison-pilot";
import { sharePage } from "@/lib/server/share";
import { configuredCheckoutPartners } from "@/lib/server/ucp-checkout";

export const generateMetadata = (): Promise<Metadata> =>
  sharePage("search", {
    title: "Chat with Vois",
    description: "Tell Vois what you need and what you can spend. Compare seller prices and ask follow-up questions in the same chat.",
  });

export default async function VoisPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { q } = await searchParams;
  return (
    <SellerSearch
      initial={typeof q === "string" ? q.slice(0, 300) : ""}
      compareEmail={offerComparisonPilot(process.env.XVOIS_OFFER_COMPARISON_PILOT) !== undefined}
      ucpOffers={Object.entries(configuredCheckoutPartners()).map(([seller, { offer }]) => ({ seller, offer }))}
    />
  );
}
