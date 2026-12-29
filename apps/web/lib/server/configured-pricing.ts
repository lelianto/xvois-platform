import { setTimeout as delay } from "node:timers/promises";
import { readPriceText } from "@xvois/compiler";
import type { PreviewPriceEvidence } from "@xvois/onboarding";
import { z } from "zod";
import { withPublicPricingPage } from "./public-pricing-browser";

const selector = z.string().trim().min(1).max(200);
const calculator = z.strictObject({
  source: z.string().url(),
  card: selector,
  plan: selector,
  price: selector,
  selected: selector,
  currency: z.string().regex(/^[A-Z]{3}$/),
  variants: z
    .array(
      z.strictObject({
        click: selector,
        selection: z.string().trim().min(1).max(200),
        quantity: z.number().int().min(1).max(100_000_000).optional(),
        period: z.enum(["monthly", "annual"]),
      }),
    )
    .min(1)
    .max(4),
});
type Calculator = z.output<typeof calculator>;

export function pricingCalculators(value: string | undefined, allowLoopback: boolean): ReadonlyMap<string, Calculator> {
  const calculators = new Map<string, Calculator>();
  if (!value || value.length > 30_000) return calculators;
  try {
    const entries = z.array(calculator).max(12).parse(JSON.parse(value));
    for (const entry of entries) {
      const url = new URL(entry.source);
      const local = allowLoopback && url.protocol === "http:" && url.hostname.endsWith(".localhost");
      if ((!local && url.protocol !== "https:") || url.username || url.password || url.hash || calculators.has(url.origin)) continue;
      calculators.set(url.origin, { ...entry, source: url.href });
    }
  } catch {
    return calculators;
  }
  return calculators;
}

function review(config: Calculator, variant: Calculator["variants"][number]): PreviewPriceEvidence {
  return {
    status: "review",
    reason: "browser_unconfirmed",
    sourceUrl: config.source,
    observedAt: new Date().toISOString(),
    ...(variant.quantity ? { quantity: variant.quantity, quantityLabel: variant.selection } : {}),
  };
}

/** Observe controlled states on a configured catalog, with the displayed source text intact. */
export async function readConfiguredPricing(config: Calculator, executablePath?: string): Promise<PreviewPriceEvidence[]> {
  const source = new URL(config.source);
  try {
    return await withPublicPricingPage(
      config.source,
      {
        local: source.protocol === "http:",
        executablePath,
        allowAsset: (request, url) => url.origin === source.origin && ["script", "stylesheet"].includes(request.resourceType()),
      },
      async (page) => {
        const card = page.locator(config.card);
        const read = () =>
          card.evaluate(
            (element, fields) => {
              const visible = (selector: string) => {
                const matches = [...element.querySelectorAll<HTMLElement>(selector)].filter((node) => node.checkVisibility());
                // biome-ignore lint/performance/useDomNodeTextContent: a price that the page hides must not be read.
                return matches.length === 1 ? matches[0].innerText.replace(/\s+/g, " ").trim().slice(0, 250) : "";
              };
              return { plan: visible(fields.plan), amount: visible(fields.price), selected: visible(fields.selected) };
            },
            { plan: config.plan, price: config.price, selected: config.selected },
            { timeout: 1_200 },
          );
        const results: PreviewPriceEvidence[] = [];
        for (const variant of config.variants) {
          let result = review(config, variant);
          try {
            const before = await read();
            const changing = before.selected !== variant.selection;
            if (changing) await page.locator(variant.click).click({ timeout: 1_200, noWaitAfter: true });
            const deadline = Date.now() + 2_000;
            while (Date.now() < deadline && page.url() === config.source) {
              const current = await read();
              if (
                current.selected === variant.selection &&
                current.plan &&
                current.amount &&
                (!changing || current.amount !== before.amount)
              ) {
                const evidence = `${current.amount} · ${current.selected}`;
                result = { ...result, plan: current.plan, evidence };
                const price = readPriceText(current.amount, { dollarCurrency: config.currency === "USD" ? "USD" : null });
                if (variant.period === "annual") {
                  result = { ...result, status: "review", reason: "annual_billing" };
                } else if (price.priceType === "fixed" && price.billingUnit === "per_month" && price.amount?.currency === config.currency) {
                  result = { ...result, status: "observed", price: price.amount, billingUnit: "per_month", plan: current.plan, evidence };
                }
                break;
              }
              await delay(50);
            }
          } catch {
            // Continue to the next configured variant with a review result for this one.
          }
          results.push(result);
        }
        return results;
      },
    );
  } catch {
    return config.variants.map((variant) => review(config, variant));
  }
}
