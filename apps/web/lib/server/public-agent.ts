import { isDirectlyPriced } from "@xvois/compiler";
import { describeOffer } from "@xvois/runtime";
import { cache } from "react";
import type { PublicAgent } from "@/components/sites/agent-view";
import { offerDescription, sellerSiteUrl } from "@/lib/quote-desk";
import { voiceConfig } from "@/lib/voice";
import { getDeals } from "./deals";
import { logError } from "./log";
import { getPlatform } from "./platform";
import { canQuote } from "./quote-desk";
import { getSellers, isLive } from "./sellers";

/** The page still works when the proof cannot be read. Then it says that there is no current proof. */
async function provenSince(host: string): Promise<string | undefined> {
  try {
    // A site on `www.` is claimed under the name without it. The proof says which hosts it covers.
    for (const name of new Set([host, host.replace(/^www\./, "")])) {
      const owner = await getPlatform().claims.owner(name);
      if (owner?.status === "verified" && owner.hosts.includes(host)) return owner.verifiedAt;
    }
    return undefined;
  } catch (error) {
    logError("domain proof could not be read", error);
    return undefined;
  }
}

/** The page works without deals. */
async function dealsOf(host: string) {
  try {
    return (await getDeals()?.offers(host)) ?? [];
  } catch (error) {
    logError("deals of an agent could not be read", error);
    return [];
  }
}

/** A live agent as everybody may see it. Once per request, because the title and the page both need it. */
export const findAgent = cache(async (param: string): Promise<PublicAgent | undefined> => {
  let name: string;
  try {
    name = decodeURIComponent(param);
  } catch {
    return undefined;
  }
  const seller = await getSellers().find(name);
  if (!seller || !isLive(seller)) return undefined;
  const { offers, pages, facts = [], ownerNotes = {}, buyLinks } = seller.approved();
  const since = await provenSince(seller.domain);
  return {
    domain: seller.domain,
    name: seller.name,
    voiceEnabled: Boolean(voiceConfig(process.env)),
    website: sellerSiteUrl(seller.domain, seller.siteUrl),
    ...(since ? { provenSince: since } : {}),
    offers: offers.map((offer) => ({
      id: offer.id,
      title: offer.title,
      description: offerDescription(offer),
      // The same words as in the answers of the agent, without the title in front.
      price: describeOffer(offer).slice(offer.title.length + 2),
      buyUrl: buyLinks?.offers[offer.id],
      quotable: isDirectlyPriced(offer),
      ...(offer.source.adapter === "owner" ? {} : { sourceUrl: offer.source.url, ownerNote: ownerNotes[offer.id] }),
    })),
    // Every price with an address of its own has its own button.
    ...(buyLinks?.general && !(offers.length > 0 && offers.every(({ id }) => buyLinks.offers[id])) ? { buyUrl: buyLinks.general } : {}),
    canQuote: canQuote(seller) && offers.some((offer) => offer.price.priceType === "fixed"),
    deals: await dealsOf(seller.domain),
    facts,
    pages: pages.map(({ url, title }) => ({ url, title })),
  };
});
