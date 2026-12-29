import { z } from "zod";
import { guardedRequest, type GuardedRequestOptions } from "@xvois/shared";
import { readBody } from "./body";

const sellerDomain = z
  .string()
  .max(253)
  .regex(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/);
export const checkoutStatusInput = z.strictObject({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/), seller: sellerDomain });
export const checkoutStatusAnswer = z.object({
  status: z.enum(["pending", "paid", "closed", "failed", "expired"]),
  offerId: z.string().min(1).max(200).optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
});
const headers = { "cache-control": "no-store" };

const failure = (status: number) => new Response(null, { status, headers });

export function checkoutStatusSellers(value?: string): Record<string, string> {
  if (!value || value.length > 30_000) return {};
  try {
    const entries = z.record(sellerDomain, z.string().url()).parse(JSON.parse(value));
    return Object.fromEntries(
      Object.entries(entries).filter(([domain, url]) => {
        const endpoint = new URL(url);
        return endpoint.origin === `https://${domain}` && !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash;
      }),
    );
  } catch {
    return {};
  }
}

/** The seller that a return link is about. A link without a name can only mean the one seller that shares its status. */
export function returnSeller(requested: string | string[] | undefined, sellers: Record<string, string>): string | undefined {
  if (requested === undefined) {
    const domains = Object.keys(sellers);
    return domains.length === 1 ? domains[0] : undefined;
  }
  return typeof requested === "string" && Object.hasOwn(sellers, requested) ? requested : undefined;
}

/** `sellers` holds the status address of each seller, see `checkoutStatusSellers`. No seller is known without it. */
export function createCheckoutStatus(sellers: Record<string, string>, network: Pick<GuardedRequestOptions, "resolver" | "fetchImpl"> = {}) {
  return async (request: Request): Promise<Response> => {
    if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? "")) return failure(415);

    try {
      const body = await readBody(request, 512);
      if (body === undefined) return failure(413);
      const parsed = checkoutStatusInput.safeParse(JSON.parse(body));
      if (!parsed.success) return failure(400);

      try {
        const { seller, token } = parsed.data;
        if (!Object.hasOwn(sellers, seller)) return failure(404);
        const remote = await guardedRequest(sellers[seller]!, {
          ...network,
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ token }),
          timeoutMs: 5_000,
          maxBytes: 4_096,
        });
        if (remote.status === 404 || remote.status === 410) return failure(404);
        if (remote.status !== 200 || !/^application\/json\b/i.test(remote.headers.get("content-type") ?? "")) return failure(502);
        const checked = checkoutStatusAnswer.safeParse(JSON.parse(remote.text()));
        return checked.success ? Response.json({ seller, ...checked.data }, { headers }) : failure(502);
      } catch {
        return failure(502);
      }
    } catch {
      return failure(400);
    }
  };
}
