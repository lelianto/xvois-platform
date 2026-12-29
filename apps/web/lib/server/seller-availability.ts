import { availabilityStateSchema, moneySchema, safeFetchHtml, type SafeFetchOptions } from "@xvois/compiler";
import type { OfferObservation } from "@xvois/protocol-adapters";
import { z } from "zod";

const sources = z.record(z.string(), z.string());
const reply = z.object({
  state: availabilityStateSchema,
  unitPrice: moneySchema.extend({ amount: z.number().int().nonnegative() }).optional(),
});
const date = z.iso.date();
const quantity = z.number().int().positive().max(100_000);

export function createSellerAvailability(config: string | undefined, network?: SafeFetchOptions) {
  const endpoints = new Map<string, URL>();
  if (config) {
    for (const [seller, value] of Object.entries(sources.parse(JSON.parse(config)))) {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.host !== seller || url.username || url.password || url.search || url.hash) {
        throw new Error("A seller availability endpoint must be an HTTPS URL on that seller's domain.");
      }
      endpoints.set(seller, url);
    }
  }

  return async (seller: string, offerId: string, request: Record<string, unknown>): Promise<OfferObservation | undefined> => {
    const endpoint = endpoints.get(seller);
    if (!endpoint) return undefined;

    const url = new URL(endpoint);
    url.searchParams.set("offerId", offerId);
    for (const field of ["date", "checkIn", "checkOut"]) {
      const parsed = date.safeParse(request[field]);
      if (parsed.success) url.searchParams.set(field, parsed.data);
    }
    const amount = quantity.safeParse(request.quantity);
    if (amount.success) url.searchParams.set("quantity", String(amount.data));

    try {
      const response = await safeFetchHtml(url.href, {
        ...network,
        maxRedirects: 0,
        maxBytes: 16_384,
        timeoutMs: 3_000,
        allowedContentTypes: ["application/json"],
      });
      const { state, unitPrice } = reply.parse(JSON.parse(response.body));
      return { state, checkedAt: new Date().toISOString(), ...(unitPrice ? { unitPrice } : {}) };
    } catch {
      return undefined;
    }
  };
}
