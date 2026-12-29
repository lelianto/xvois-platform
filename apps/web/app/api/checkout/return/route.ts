import { checkoutStatusSellers, createCheckoutStatus } from "@/lib/server/checkout-status";
import { clientAddress, createRateLimit } from "@/lib/server/rate-limit";

const status = createCheckoutStatus(checkoutStatusSellers(process.env.XVOIS_CHECKOUT_STATUS_ENDPOINTS));
const limit = createRateLimit({ perClient: 20, total: 300, windowMs: 60_000 });

export function POST(request: Request): Promise<Response> | Response {
  const wait = limit(clientAddress(request.headers));
  return wait
    ? new Response(null, { status: 429, headers: { "cache-control": "no-store", "retry-after": String(wait) } })
    : status(request);
}
