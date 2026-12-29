import type { Metadata } from "next";
import { connection } from "next/server";
import { CheckoutReturn } from "@/components/checkout-return";
import { ToolPage } from "@/components/tool-page";
import { checkoutStatusSellers } from "@/lib/server/checkout-status";
import { sharePage } from "@/lib/server/share";

export const generateMetadata = (): Promise<Metadata> =>
  sharePage("checkout", {
    title: "Checkout status",
    description: "See what the seller has confirmed for a checkout.",
    robots: { index: false, follow: false },
    referrer: "no-referrer",
  });

export default async function CheckoutReturnPage({ searchParams }: { searchParams: Promise<{ seller?: string | string[] }> }) {
  await connection();
  const { seller: requested } = await searchParams;
  const sellers = checkoutStatusSellers(process.env.XVOIS_CHECKOUT_STATUS_ENDPOINTS);
  const seller = typeof requested === "string" && Object.hasOwn(sellers, requested) ? requested : undefined;
  return (
    <ToolPage
      title="Checkout status"
      lead={
        seller
          ? `See what ${seller} has confirmed for the checkout you shared.`
          : "The link must name a seller that shares its checkout status here."
      }
    >
      <CheckoutReturn seller={seller} />
    </ToolPage>
  );
}
