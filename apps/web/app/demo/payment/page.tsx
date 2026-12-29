import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DemoCheckout, type DemoPurchase } from "@/components/demo-checkout";
import { toDeskOffers } from "@/lib/quote-desk";
import { quotePath } from "@/lib/quote-path";
import { getSellers, isLive } from "@/lib/server/sellers";
import { plainText } from "@/lib/sites-client";
import { sharePage } from "@/lib/server/share";

export const generateMetadata = (): Promise<Metadata> =>
  sharePage("demo-checkout", {
    title: "Demo checkout",
    description: "Preview how an agent prepares a payment for you to review.",
    robots: { index: false, follow: false },
  });

const example: DemoPurchase = {
  seller: "Sample store",
  title: "Agency plan",
  amount: "USD 49.00",
  amountKind: "sample",
  billing: "per month",
  back: "/quote-desk",
};

export default async function DemoPaymentPage({
  searchParams,
}: {
  searchParams: Promise<{ seller?: string | string[]; offer?: string | string[] }>;
}) {
  const { seller: domain, offer: offerId } = await searchParams;
  if (domain === undefined && offerId === undefined) return <DemoCheckout purchase={example} />;
  if (typeof domain !== "string" || domain.length > 253 || typeof offerId !== "string" || offerId.length > 64) notFound();

  const seller = await getSellers().find(domain);
  if (!seller || seller.domain !== domain || !isLive(seller)) notFound();
  const offer = seller.approved().offers.find(({ id }) => id === offerId);
  if (!offer) notFound();
  const [row] = toDeskOffers([offer]);
  if (!row?.price) notFound();

  return (
    <DemoCheckout
      purchase={{
        seller: plainText(seller.name),
        title: row.title,
        amount: row.price,
        amountKind: "listed",
        billing: row.billing,
        back: quotePath(seller.domain, row.id),
      }}
    />
  );
}
