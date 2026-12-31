import { randomUUID } from "node:crypto";
import type { Store } from "@xvois/store";
import { createCheckoutAttribution } from "./checkout-attribution";
import { configuredCheckoutPartners, readSellerCheckout, sellerCheckoutRequest, toUcpAmount } from "./ucp-checkout";

type Reader = Parameters<ReturnType<typeof createCheckoutAttribution>["reconcile"]>[0];
const cursor = { collection: "commerce_jobs", id: "reconcile_ucp" };

export function sellerCheckoutReader(env: NodeJS.ProcessEnv = process.env): Reader | undefined {
  const partners = configuredCheckoutPartners(env);
  if (!Object.keys(partners).length) return;
  const profile = new URL("/.well-known/ucp", env.XVOIS_UCP_PROFILE_ORIGIN || "https://xvois.com").href;
  return async ({ seller, environment, checkoutId, currency, amount }) => {
    const partner = Object.hasOwn(partners, seller) && partners[seller];
    const total = toUcpAmount(amount, currency);
    if (!partner || (partner.sandbox ? "sandbox" : "production") !== environment || total === undefined) {
      return { status: "pending" };
    }
    const response = await sellerCheckoutRequest({ partner, profile, id: checkoutId, idempotencyKey: randomUUID() });
    const state =
      response.status === 200
        ? readSellerCheckout(JSON.parse(response.text()), { seller, id: checkoutId, currency, amount: total })
        : undefined;
    if (state?.status === "confirmed" && state.order) return { status: "confirmed", orderId: state.order };
    return { status: state?.status === "closed" ? "closed" : "pending" };
  };
}

export async function reconcileCheckoutBatch(store: Store, env: NodeJS.ProcessEnv = process.env) {
  const read = sellerCheckoutReader(env);
  if (!read) return;
  const previous = (await store.get<{ after?: string }>(cursor.collection, cursor.id))?.after;
  const { next, ...result } = await createCheckoutAttribution(store).reconcile(read, { limit: 8, after: previous });
  await store.transaction(async (tx) => {
    const current = (await tx.get<{ after?: string }>(cursor.collection, cursor.id))?.after;
    if (current !== previous) return;
    if (next) tx.set(cursor.collection, cursor.id, { after: next });
    else tx.delete(cursor.collection, cursor.id);
  });
  return result;
}
