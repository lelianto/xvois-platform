import { type BrowserPriceResult, readBrowserPrice } from "./browser-pricing";
import { withPublicPricingPage } from "./public-pricing-browser";

export const ELASTIC_PRICING_URL = "https://elasticemail.com/email-marketing-pricing";
const assets = "https://cdn.elasticemail.com";
const plan = "Starter";
const permitted = new Set([2500, 5000]);
export async function readElasticPricing(
  volumes: readonly number[],
  options: { source?: string; allowLoopback?: boolean; executablePath?: string } = {},
): Promise<BrowserPriceResult[]> {
  const source = options.source ?? ELASTIC_PRICING_URL;
  const target = new URL(source);
  const origin = target.origin;
  const local =
    options.allowLoopback === true &&
    target.protocol === "http:" &&
    target.hostname === "elasticemail.localhost" &&
    source === `${origin}/email-marketing-pricing`;
  if (source !== ELASTIC_PRICING_URL && !local) throw new Error("Unsupported Elastic Email pricing address.");
  if (volumes.length > 6 || !volumes.every((volume) => permitted.has(volume))) {
    throw new Error("Pilih hingga enam volume dari 2500 dan 5000 kontak.");
  }
  return withPublicPricingPage(
    source,
    {
      local,
      executablePath: options.executablePath,
      allowAsset: (request, url) =>
        (url.origin === origin || url.origin === assets) &&
        url.pathname.startsWith("/_next/static/") &&
        ["script", "stylesheet"].includes(request.resourceType()),
    },
    async (page) => {
      const card = page.locator('div:has(> p:text-is("Starter"))').filter({
        has: page.getByRole("button", { name: "Increase button", exact: true }),
      });
      const picker = card.locator('[aria-label="mobile pricing tiers stepper"]').filter({ visible: true });
      const getSelected = async (timeout: number) => Number((await picker.innerText({ timeout })).trim().replaceAll(",", ""));
      const fields = {
        plan: ":scope > p",
        price: ":scope > div:first-of-type",
        volume: ":scope > div:nth-of-type(2) p",
        terms: ":scope > div:nth-of-type(2) p",
      };
      const results: BrowserPriceResult[] = [];
      for (const quantity of volumes) {
        results.push(
          await readBrowserPrice({
            page,
            card,
            fields,
            plan,
            quantity,
            unit: "contacts",
            currency: "USD",
            source,
            timeoutMs: 8000,
            getSelected,
            choose: async (target, timeout) => {
              const current = await getSelected(timeout);
              if (!permitted.has(current)) throw new Error("Volume awal tidak termasuk dalam skenario uji.");
              if (current === target) return;
              const name = target > current ? "Increase button" : "Decrease button";
              await card.getByRole("button", { name, exact: true }).click({ timeout });
            },
          }),
        );
      }
      return results;
    },
  );
}
