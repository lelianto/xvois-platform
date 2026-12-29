import { clientKey } from "@xvois/onboarding";

export interface RateLimitOptions {
  perClient: number;
  /** Limit for all clients together, which also bounds how many clients are remembered. */
  total: number;
  windowMs: number;
  now?: () => number;
}

/** Counts requests per fixed window in this server's memory. Returns 0, or the seconds to wait. */
export function createRateLimit({ perClient, total, windowMs, now = Date.now }: RateLimitOptions): (client: string) => number {
  let endsAt = 0;
  let all = 0;
  let clients = new Map<string, number>();
  return (client) => {
    const at = now();
    if (at >= endsAt) {
      endsAt = at + windowMs;
      all = 0;
      clients = new Map();
    }
    const count = clients.get(client) ?? 0;
    if (count >= perClient || all >= total) return Math.max(1, Math.ceil((endsAt - at) / 1000));
    clients.set(client, count + 1);
    all += 1;
    return 0;
  };
}

/**
 * Who a request counts for: the address that Cloud Run appended, or its whole network for IPv6. Everything before that comes
 * from the client and proves nothing.
 */
export function clientAddress(headers: Pick<Headers, "get">): string {
  return clientKey(headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() || "unknown");
}
