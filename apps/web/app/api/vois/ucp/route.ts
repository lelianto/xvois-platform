import { hashQuote, quoteSchema, verifyQuote } from "@xvois/trust";
import { z } from "zod";
import { readBody } from "@/lib/server/body";
import { createBuyerCheckouts } from "@/lib/server/buyer-checkout";
import { createCheckoutAttribution } from "@/lib/server/checkout-attribution";
import { getCommerceHttp } from "@/lib/server/http";
import { logError } from "@/lib/server/log";
import { platformIfReady, publicUrlFromEnv } from "@/lib/server/platform";
import { clientAddress, createRateLimit } from "@/lib/server/rate-limit";
import {
  canReadCheckout,
  checkoutLineItem,
  checkoutStatusToken,
  configuredCheckoutPartners,
  readSellerCheckout,
  sellerCheckoutRequest,
  toUcpAmount,
  ucpSessionId,
} from "@/lib/server/ucp-checkout";
import type { SellerCheckout } from "@/lib/ucp-checkout";

export const runtime = "nodejs";
const limit = createRateLimit({ perClient: 25, total: 300, windowMs: 60_000 });
const seller = z
  .string()
  .max(253)
  .regex(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/);
const input = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("create"),
    seller,
    requestId: z.uuid(),
    quote: quoteSchema,
    authorize: z.literal(true).optional(),
    intent: z.uuid().optional(),
  }),
  z.strictObject({
    action: z.literal("status"),
    seller,
    requestId: z.uuid(),
    id: ucpSessionId,
    amount: z.number().int().positive(),
    currency: z.string().regex(/^[A-Z]{3}$/),
    statusToken: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  }),
]);

const answer = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const error = (status: number, message: string) => answer({ error: message }, status);

export async function POST(request: Request) {
  if (limit(clientAddress(request.headers))) return error(429, "Try again shortly.");
  if (!/^application\/json(?:;|$)/i.test(request.headers.get("content-type") ?? "")) return error(415, "Use JSON.");
  let body: unknown;
  try {
    const raw = await readBody(request, 16_384);
    if (raw === undefined) return error(413, "Checkout request is too large.");
    body = JSON.parse(raw);
  } catch {
    return error(400, "Invalid checkout request.");
  }
  const parsed = input.safeParse(body);
  if (!parsed.success) return error(400, "Invalid checkout request.");
  const data = parsed.data;
  const partners = configuredCheckoutPartners();
  if (!Object.hasOwn(partners, data.seller)) return error(404, "This seller does not share checkout sessions.");
  const partner = partners[data.seller];
  try {
    const profile = new URL("/.well-known/ucp", process.env.XVOIS_UCP_PROFILE_ORIGIN || "https://xvois.com").href;
    const environment = partner.sandbox ? ("sandbox" as const) : ("production" as const);
    const platform = data.action === "status" || data.authorize ? platformIfReady() : undefined;
    const ledger = platform ? createCheckoutAttribution(platform.store) : undefined;
    const complete = (state: SellerCheckout, amount: number) =>
      state.status === "confirmed" && state.order
        ? ledger
            ?.complete({
              seller: data.seller,
              environment,
              currency: state.currency,
              amount,
              checkoutId: state.id,
              orderId: state.order,
            })
            .catch((error: unknown) => {
              logError("Verified checkout attribution could not be recorded", error);
            })
        : undefined;
    if (data.action === "status") {
      if (!canReadCheckout(partner, data)) return error(403, "The checkout status could not be authorized.");
      const amount = toUcpAmount(data.amount, data.currency);
      if (amount === undefined) return error(400, "Invalid checkout total.");
      const response = await sellerCheckoutRequest({ partner, profile, id: data.id, idempotencyKey: data.requestId });
      if (response.status === 404) return error(404, "This seller checkout could not be found.");
      const state = response.status === 200 ? readSellerCheckout(JSON.parse(response.text()), { ...data, amount }) : undefined;
      if (!state) return error(502, "Could not verify the checkout status. Try again shortly.");
      const attribution = await complete(state, data.amount);
      return answer({ ...state, amount: data.amount, statusToken: data.statusToken, attribution });
    }

    const keyUrl = new URL("/api/quotes/key", request.url);
    keyUrl.searchParams.set("seller", data.seller);
    const keyResponse = await getCommerceHttp().quoteKey(new Request(keyUrl));
    const key = keyResponse.ok ? await keyResponse.json() : null;
    const verified =
      key?.publicKey &&
      key.keyId === data.quote.signature.keyId &&
      verifyQuote(data.quote, {
        publicKey: key.publicKey,
        now: new Date(),
        expected: { domain: data.seller, offerId: partner.offer },
      });
    if (!verified?.valid) return error(409, "Request a new verified quote before continuing.");

    const { amount, currency } = data.quote.totals.total;
    const total = toUcpAmount(amount, currency);
    if (total === undefined || data.quote.quoteId.length > 200) return error(409, "This quote has no supported checkout total.");
    const quantity = data.quote.lineItems.find((line) => line.kind === "item")?.quantity;
    if (!quantity) return error(409, "This quote has no supported checkout item.");
    const item = checkoutLineItem(partner, { currency, amount, minorAmount: total, quantity });
    if (!item) return error(409, "The seller cannot use this item's quoted currency.");
    if (data.authorize && request.headers.get("origin") !== new URL(publicUrlFromEnv()).origin) {
      return error(403, "Authorize the checkout from XVOIS.");
    }
    const session = data.authorize ? await platform?.sessions.read(request) : undefined;
    const intent = data.intent && platform && session ? await createBuyerCheckouts(platform.store).read(data.intent) : undefined;
    const quoteFingerprint = hashQuote(data.quote);
    if (
      data.intent &&
      (!intent || partner.sandbox || intent.id !== data.requestId || intent.seller !== data.seller || intent.quoteHash !== quoteFingerprint)
    ) {
      return error(403, "Sign in and use the approval link for this exact quote.");
    }
    const approval = session && {
      seller: data.seller,
      environment,
      requestId: data.requestId,
      buyerAccountId: session.actor.accountId,
      ...(intent && { buyerAgent: intent.buyerAgent, independent: intent.independent === true }),
      offerId: partner.offer,
      quoteId: data.quote.quoteId,
      quoteFingerprint,
      amount,
      currency,
    };
    if (approval && !(await ledger?.authorize(approval))) return error(409, "This request already authorizes a different checkout.");
    const response = await sellerCheckoutRequest({
      partner,
      profile,
      idempotencyKey: data.requestId,
      quoteId: data.quote.quoteId,
      body: { line_items: [item] },
    });
    const state = [200, 201].includes(response.status)
      ? readSellerCheckout(JSON.parse(response.text()), { seller: data.seller, amount: total, currency })
      : undefined;
    if (!state) return error(409, "The seller could not confirm this total. Request a new quote before paying.");
    if (approval && !(await ledger?.bind(approval, state.id)))
      return error(409, "The seller returned a different checkout for this request.");
    const attribution = approval ? await complete(state, amount) : undefined;
    return answer({
      ...state,
      amount,
      statusToken: checkoutStatusToken(partner, { seller: data.seller, id: state.id, currency, amount }),
      attribution,
    });
  } catch {
    return error(502, "The seller checkout is unavailable. Try again shortly.");
  }
}
