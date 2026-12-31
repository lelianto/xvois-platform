import type { Metadata } from "next";
import { ToolPage } from "@/components/tool-page";
import { VoisCheckout } from "@/components/vois-checkout";
import { createBuyerCheckouts } from "@/lib/server/buyer-checkout";
import { platformIfReady } from "@/lib/server/platform";
import { sharePage } from "@/lib/server/share";

export const generateMetadata = (): Promise<Metadata> =>
  sharePage("checkout", {
    title: "Approve seller checkout",
    description: "Review and approve a quote before continuing to the seller.",
    robots: { index: false, follow: false },
    referrer: "no-referrer",
  });
export const dynamic = "force-dynamic";

export default async function ApproveCheckout({ searchParams }: { searchParams: Promise<{ id?: string | string[] }> }) {
  const { id } = await searchParams;
  const platform = platformIfReady();
  const intent = platform && typeof id === "string" ? await createBuyerCheckouts(platform.store).read(id) : undefined;
  if (!intent?.quote) {
    return <ToolPage title="Checkout approval unavailable" lead="Ask your Buyer Agent for a new approval link." />;
  }
  return (
    <ToolPage title="Approve seller checkout" lead={`${intent.buyerAgent} requested this quote from ${intent.seller}.`}>
      <div className="mx-auto mt-8 max-w-measure">
        <VoisCheckout
          seller={intent.seller}
          domain={intent.seller}
          offerId={intent.quote.offer.id}
          quote={intent.quote}
          intent={intent.id}
        />
      </div>
    </ToolPage>
  );
}
