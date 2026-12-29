import type { PreviewPriceEvidence, SiteContent } from "@xvois/onboarding";
import { ELASTIC_PRICING_URL, readElasticPricing } from "./elastic-pricing";
import { pricingCalculators, readConfiguredPricing } from "./configured-pricing";

const sources = {
  elasticemail: ELASTIC_PRICING_URL,
  mailjet: "https://www.mailjet.com/pricing/",
  campaignmonitor: "https://www.campaignmonitor.com/pricing/",
};

function pricingTarget(siteUrl: string, allowLoopback: boolean) {
  const { hostname, origin, protocol } = new URL(siteUrl);
  for (const [vendor, sourceUrl] of Object.entries(sources)) {
    const source = new URL(sourceUrl);
    if (protocol === "https:" && hostname.replace(/^www\./, "") === source.hostname.replace(/^www\./, "")) {
      return { vendor, sourceUrl, local: false };
    }
    if (allowLoopback && protocol === "http:" && hostname === `${vendor}.localhost`) {
      return { vendor, sourceUrl: `${origin}${source.pathname}`, local: true };
    }
  }
  return undefined;
}

export function previewPricingEvidence(options: { allowLoopback: boolean; executablePath?: string; calculators?: string }) {
  const calculators = pricingCalculators(options.calculators, options.allowLoopback);
  return async (content: SiteContent): Promise<PreviewPriceEvidence[]> => {
    const configured = calculators.get(new URL(content.siteUrl).origin);
    if (configured) return readConfiguredPricing(configured, options.executablePath);
    const target = pricingTarget(content.siteUrl, options.allowLoopback);
    const sourceUrl = content.pricingPage?.sourceUrl ?? target?.sourceUrl;
    if (!sourceUrl) return [];
    const { vendor, local } = target ?? {};
    const review = (reason: Extract<PreviewPriceEvidence, { status: "review" }>["reason"]): PreviewPriceEvidence => ({
      status: "review",
      reason,
      sourceUrl,
      observedAt: new Date().toISOString(),
    });

    if (vendor === "elasticemail") {
      const volumes = [2500, 5000].filter(
        (volume) =>
          !content.offers.some(
            (offer) =>
              offer.source.url === sourceUrl &&
              /\bstarter\b/i.test(offer.title) &&
              offer.price.priceType === "fixed" &&
              offer.price.billingUnit === "per_month" &&
              offer.title.includes(`${volume.toLocaleString("en-US")} contacts`),
          ),
      );
      if (!volumes.length) return [];
      try {
        const results = await readElasticPricing(volumes, {
          source: sourceUrl,
          allowLoopback: Boolean(local),
          executablePath: options.executablePath,
        });
        return results.map(
          (result): PreviewPriceEvidence =>
            result.status === "review"
              ? { ...review("browser_unconfirmed"), plan: result.plan, quantity: result.quantity }
              : {
                  status: "observed",
                  sourceUrl,
                  plan: result.plan,
                  quantity: result.quantity,
                  price: result.price,
                  billingUnit: result.billingUnit,
                  observedAt: result.observedAt,
                  terms: result.terms,
                  evidence: `${result.evidence.price} · ${result.evidence.volume}`,
                },
        );
      } catch {
        return volumes.map((quantity) => ({ ...review("browser_unconfirmed"), plan: "Starter", quantity }));
      }
    }

    if (
      vendor === "campaignmonitor" &&
      content.offers.some((offer) => offer.source.url === sourceUrl && offer.price.priceType !== "quote_only")
    ) {
      return [];
    }
    const annual = content.pricingPage?.annual;
    if (!target && !annual?.length) return [];
    if (!annual) return [review("page_unavailable")];
    return annual.length
      ? annual.map(({ plan, evidence }) => ({
          status: "review",
          reason: "annual_billing",
          plan,
          evidence,
          sourceUrl,
          observedAt: content.readAt,
        }))
      : [review("price_unavailable")];
  };
}

/** Read these plans with the usual isolated page reader, even if the limited crawl missed the pricing link. */
export function previewPricingPath(siteUrl: string, allowLoopback: boolean): string | undefined {
  const target = pricingTarget(siteUrl, allowLoopback);
  return target && target.vendor !== "elasticemail" ? new URL(target.sourceUrl).pathname : undefined;
}
