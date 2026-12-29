import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { cache, Suspense } from "react";
import { QuoteDesk } from "@/components/quote-desk";
import { Notice } from "@/components/ui/notice";
import { sellerSiteUrl, toDeskOffers } from "@/lib/quote-desk";
import { quotePath } from "@/lib/quote-path";
import { getCommerce } from "@/lib/server/commerce";
import { canQuote, keyIsPublished } from "@/lib/server/quote-desk";
import { findAgent } from "@/lib/server/public-agent";
import { getSellers, isLive, type Seller } from "@/lib/server/sellers";
import { shareAgent } from "@/lib/server/share";
import { plainText } from "@/lib/sites-client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ domain: string }>;
  searchParams?: Promise<{ offer?: string | string[] }>;
}

/** Once per request, because the title and the page both need it. */
const findSeller = cache(async (param: string): Promise<Seller> => {
  let name: string;
  try {
    name = decodeURIComponent(param);
  } catch {
    notFound();
  }
  const seller = await getSellers().find(name);
  if (!seller || !isLive(seller)) notFound();
  // Use the exact seller host for quote and key verification.
  if (name !== seller.domain) redirect(quotePath(seller.domain));
  return seller;
});

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const seller = await findSeller((await params).domain);
  const agent = await findAgent(seller.domain);
  if (!agent) notFound();
  const name = plainText(seller.name);
  const offer = (await searchParams)?.offer;
  return shareAgent(
    agent,
    {
      title: `Get a signed quote from ${name} (${seller.domain})`,
      shareTitle: `Get a signed quote from ${name}`,
      description: `Get a signed quote for an offer of ${seller.domain} and check the signature in your browser.`,
    },
    typeof offer === "string" ? offer : undefined,
  );
}

async function KeyNotice({ domain, keyId }: { domain: string; keyId: string }) {
  if ((await keyIsPublished(domain, keyId)) !== false) return null;
  return (
    <Notice tone="attention" data-testid="key-notice" className="mx-auto mt-8 max-w-bar">
      A browser cannot read the signing key of this seller on {domain} yet. You can get a quote, but you cannot check it or agree to its
      price.
    </Notice>
  );
}

export default async function SellerQuotePage({ params, searchParams }: Props) {
  const seller = await findSeller((await params).domain);
  const approved = seller.approved();
  const approvedOffers = new Map(approved.offers.map((offer) => [offer.id, offer]));
  const offers = toDeskOffers(
    (await getCommerce().listOffers({ seller: seller.domain })).flatMap((offer) => {
      const approvedOffer = approvedOffers.get(offer.id);
      return approvedOffer ? [approvedOffer] : offer.price.priceType !== "fixed" ? [offer] : [];
    }),
    approved.buyLinks,
  );
  const website = sellerSiteUrl(seller.domain, seller.siteUrl);
  const selectedOffer = (await searchParams)?.offer;
  const signs = canQuote(seller);
  return (
    <QuoteDesk
      seller={{ name: plainText(seller.name), domain: seller.domain }}
      offers={offers}
      initialOfferId={typeof selectedOffer === "string" ? selectedOffer : undefined}
      canQuote={signs}
      keyMode={seller.hostedQuoteKey ? "xvois" : "seller"}
      website={website}
      notice={
        signs && seller.key && !seller.hostedQuoteKey ? (
          <Suspense fallback={null}>
            <KeyNotice domain={seller.domain} keyId={seller.key.keyId} />
          </Suspense>
        ) : null
      }
    />
  );
}
