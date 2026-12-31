import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { guardedRequest, type GuardedRequestOptions } from "@xvois/shared";
import { z } from "zod";
import { CHECKOUT_CAPABILITY, type SellerCheckout, UCP_VERSION } from "../ucp-checkout";

const domain = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
const idSchema = z.string().regex(/^[A-Za-z0-9_-]{8,120}$/);
const partnerSchema = z.object({
  endpoint: z.url(),
  key: z
    .string()
    .min(32)
    .max(512)
    .regex(/^[\x21-\x7E]+$/),
  offer: z.string().min(1).max(160),
  item: z.string().min(1).max(160).optional(),
  sandbox: z.boolean().optional(),
});
type Partner = z.infer<typeof partnerSchema>;
export type CheckoutExpectation = { seller: string; currency: string; amount: number; id?: string };
type Network = Pick<GuardedRequestOptions, "fetchImpl" | "resolver">;

const partnerMap = z.record(z.string(), z.unknown());

export function checkoutPartners(value: string | undefined, allowSandbox = false): Record<string, Partner> {
  if (!value || value.length > 30_000) return {};
  try {
    const config = partnerMap.parse(JSON.parse(value));
    return Object.fromEntries(
      Object.entries(config).flatMap(([seller, entry]) => {
        const result = partnerSchema.safeParse(entry);
        if (!result.success || (result.data.sandbox && !allowSandbox)) return [];
        const partner = result.data;
        const endpoint = new URL(partner.endpoint);
        return domain.test(seller) &&
          endpoint.origin === `https://${seller}` &&
          !endpoint.username &&
          !endpoint.password &&
          !endpoint.search &&
          !endpoint.hash
          ? [[seller, partner]]
          : [];
      }),
    );
  } catch {
    return {};
  }
}

export function configuredCheckoutPartners(env: NodeJS.ProcessEnv = process.env) {
  return checkoutPartners(env.XVOIS_UCP_PARTNERS, env.XVOIS_UCP_ALLOW_SANDBOX === "true");
}

export function checkoutStatusToken(partner: Partner, checkout: CheckoutExpectation & { id: string }): string {
  const { seller, id, currency, amount } = checkout;
  return createHmac("sha256", partner.key)
    .update(JSON.stringify(["xvois/ucp/status/v1", seller, id, currency, amount]))
    .digest("base64url");
}

export function canReadCheckout(partner: Partner, checkout: CheckoutExpectation & { id: string; statusToken: string }): boolean {
  const actual = Buffer.from(checkout.statusToken, "ascii");
  const expected = Buffer.from(checkoutStatusToken(partner, checkout), "ascii");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function checkoutLineItem(partner: Partner, quote: { currency: string; amount: number; minorAmount: number; quantity: number }) {
  const item = partner.item ?? partner.offer;
  if (item.includes("{amountIdr}")) {
    if (quote.currency !== "IDR") return;
    return { item: { id: item.replaceAll("{amountIdr}", String(quote.amount)) }, quantity: 1 };
  }
  if (item.includes("{amountMinor}")) {
    return { item: { id: item.replaceAll("{amountMinor}", String(quote.minorAmount)) }, quantity: 1 };
  }
  return { item: { id: item }, quantity: quote.quantity };
}

export function ucpProfile() {
  return {
    ucp: {
      version: UCP_VERSION,
      capabilities: {
        [CHECKOUT_CAPABILITY]: [
          {
            version: UCP_VERSION,
            spec: `https://ucp.dev/${UCP_VERSION}/specification/shopping/checkout`,
            schema: `https://ucp.dev/${UCP_VERSION}/schemas/shopping/checkout.json`,
          },
        ],
      },
    },
  };
}

const checkout = z.object({
  ucp: z.object({ version: z.literal(UCP_VERSION), status: z.literal("success").optional() }),
  id: idSchema,
  currency: z.string().regex(/^[A-Z]{3}$/),
  totals: z.array(z.object({ type: z.string(), amount: z.number().int().nonnegative() })).max(30),
  status: z.enum(["incomplete", "requires_escalation", "ready_for_complete", "complete_in_progress", "completed", "canceled"]),
  continue_url: z.url().max(2048).optional(),
  order: z.object({ id: z.string().min(1).max(200) }).optional(),
});

export function toUcpAmount(amount: number, currency: string): number | undefined {
  // XVOIS quote and budget APIs use whole rupiah. UCP uses ISO minor units.
  const converted = currency === "IDR" ? amount * 100 : amount;
  return Number.isSafeInteger(converted) && converted > 0 ? converted : undefined;
}

export function readSellerCheckout(value: unknown, expected: CheckoutExpectation): SellerCheckout | undefined {
  const parsed = checkout.safeParse(value);
  if (!parsed.success) return;
  const data = parsed.data;
  const totals = data.totals.filter(({ type }) => type === "total");
  if (
    totals.length !== 1 ||
    totals[0].amount !== expected.amount ||
    data.currency !== expected.currency ||
    (expected.id && data.id !== expected.id)
  )
    return;
  const shared = { id: data.id, currency: data.currency, amount: expected.amount };
  if (data.status === "completed") return data.order ? { ...shared, status: "confirmed", order: data.order.id } : undefined;
  if (data.status === "canceled") return { ...shared, status: "closed" };
  const url = data.continue_url ? new URL(data.continue_url) : undefined;
  if (url && (url.origin !== `https://${expected.seller}` || url.username || url.password)) return;
  const href = url?.href;
  if (data.status === "complete_in_progress") return { ...shared, status: "pending", href };
  return href ? { ...shared, status: "review", href } : undefined;
}

export function loadUcpProfile(seller: string, network?: Network) {
  if (!domain.test(seller)) throw new Error("Invalid merchant domain.");
  return guardedRequest(`https://${seller}/.well-known/ucp`, { ...network, maxBytes: 32_768, timeoutMs: 6_000 });
}

export function sellerCheckoutRequest(options: {
  partner: Partner;
  profile: string;
  idempotencyKey: string;
  id?: string;
  body?: object;
  method?: "GET" | "POST";
  cancel?: boolean;
  quoteId?: string;
  network?: Network;
}) {
  const { partner, id, body, profile, idempotencyKey } = options;
  const path = id ? `/${encodeURIComponent(id)}${options.cancel ? "/cancel" : ""}` : "";
  return guardedRequest(`${partner.endpoint.replace(/\/$/, "")}/checkout-sessions${path}`, {
    ...options.network,
    method: options.method ?? (body ? "POST" : "GET"),
    headers: {
      authorization: `Bearer ${partner.key}`,
      "ucp-agent": `profile="${profile}"`,
      "request-id": randomUUID(),
      "idempotency-key": idempotencyKey,
      ...(options.quoteId ? { "x-xvois-quote-id": encodeURIComponent(options.quoteId) } : {}),
      ...(body ? { "content-type": "application/json" } : {}),
      accept: "application/json",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    timeoutMs: 8_000,
    maxBytes: 32_768,
  });
}

export const ucpSessionId = idSchema;
