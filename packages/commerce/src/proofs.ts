import type { Money } from "@xvois/compiler";
import { XvoisError } from "@xvois/shared";
import { hashQuote, verifyCompact, type CompactSigner } from "@xvois/trust";
import type { Order, OrderConsent } from "./types.js";

/** Signed content of `OrderConsent.token`. */
export interface OrderConsentPayload {
  typ: "xvois-order-consent";
  test: true;
  keyId: string;
  orderId: string;
  buyerId: string;
  sellerDomain: string;
  quoteId: string;
  quoteHash: string;
  total: Money;
  method: OrderConsent["method"];
  mandateId?: string;
  /** Id of the person who approved, when `method` is `human`. */
  humanId?: string;
  grantedAt: string;
}

/** Signed content of `Order.receipt`. It proves that a test order ended, never that money moved. */
export interface OrderReceiptPayload {
  typ: "xvois-order-receipt";
  test: true;
  notice: "Test order. No payment was made.";
  keyId: string;
  orderId: string;
  buyerId: string;
  sellerDomain: string;
  quoteId: string;
  quoteHash: string;
  total: Money;
  consentMethod: OrderConsent["method"];
  completedAt: string;
}

function common(order: Order, signer: CompactSigner) {
  return {
    test: true,
    keyId: signer.keyId,
    orderId: order.id,
    buyerId: order.buyerId,
    sellerDomain: order.sellerDomain,
    quoteId: order.quote.quoteId,
    quoteHash: hashQuote(order.quote),
    total: order.quote.totals.total,
  } as const;
}

export async function signOrderConsent(
  order: Order,
  grant: { method: "human"; humanId: string } | { method: "mandate"; mandateId: string },
  grantedAt: string,
  signer: CompactSigner,
): Promise<OrderConsent> {
  const payload: OrderConsentPayload = { typ: "xvois-order-consent", ...common(order, signer), ...grant, grantedAt };
  return {
    quoteId: payload.quoteId,
    quoteHash: payload.quoteHash,
    method: grant.method,
    ...(grant.method === "mandate" ? { mandateId: grant.mandateId } : {}),
    grantedAt,
    token: await signer.sign(payload),
  };
}

/** Whether the consent names the quote that the order holds now. Does not check the signature. */
export function consentMatchesQuote(order: Pick<Order, "quote" | "consent">): boolean {
  return order.consent?.quoteId === order.quote.quoteId && order.consent.quoteHash === hashQuote(order.quote);
}

/** Whether a valid signed consent covers exactly this order and this quote. */
export function verifyOrderConsent(order: Pick<Order, "id" | "quote" | "consent">, publicKey: string): boolean {
  if (!order.consent || !consentMatchesQuote(order)) return false;
  const result = verifyCompact(order.consent.token, publicKey);
  if (!result.valid) return false;
  const payload = result.payload as Partial<OrderConsentPayload>;
  return (
    payload.typ === "xvois-order-consent" &&
    payload.orderId === order.id &&
    payload.quoteId === order.consent.quoteId &&
    payload.quoteHash === order.consent.quoteHash &&
    payload.method === order.consent.method
  );
}

export function signReceipt(order: Order, completedAt: string, signer: CompactSigner): Promise<string> {
  if (!order.consent || !consentMatchesQuote(order)) {
    throw new XvoisError("CONSENT_INVALID", "The consent does not match the quote of this order.");
  }
  const payload: OrderReceiptPayload = {
    typ: "xvois-order-receipt",
    notice: "Test order. No payment was made.",
    ...common(order, signer),
    consentMethod: order.consent.method,
    completedAt,
  };
  return signer.sign(payload);
}

/** Returns the receipt, or throws CONSENT_INVALID. A consent token is not a receipt. */
export function verifyReceipt(token: string, publicKey: string): OrderReceiptPayload {
  const result = verifyCompact(token, publicKey);
  if (!result.valid) throw new XvoisError("CONSENT_INVALID", result.reasons.join(" "));
  if (result.payload.typ !== "xvois-order-receipt") throw new XvoisError("CONSENT_INVALID", "The signed token is not a receipt.");
  return result.payload as unknown as OrderReceiptPayload;
}
