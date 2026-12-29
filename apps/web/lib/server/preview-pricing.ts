import type { PreviewPriceEvidence, SiteContent } from "@xvois/onboarding";
import { pricingCalculators, readConfiguredPricing } from "./configured-pricing";

/** What the pricing page of a new site shows, and why the owner has to look at it before the agent may use it. */
export function previewPricingEvidence(options: { allowLoopback: boolean; executablePath?: string; calculators?: string }) {
  const calculators = pricingCalculators(options.calculators, options.allowLoopback);
  return async (content: SiteContent): Promise<PreviewPriceEvidence[]> => {
    const configured = calculators.get(new URL(content.siteUrl).origin);
    if (configured) return readConfiguredPricing(configured, options.executablePath);
    const { sourceUrl, annual } = content.pricingPage ?? {};
    if (!sourceUrl || !annual) return [];
    const review = { status: "review", sourceUrl, observedAt: content.readAt } as const;
    if (annual.length > 0) return annual.map(({ plan, evidence }) => ({ ...review, reason: "annual_billing", plan, evidence }));
    const priced = content.offers.some(({ price }) => price.priceType !== "quote_only");
    return priced ? [] : [{ ...review, reason: "price_unavailable" }];
  };
}
