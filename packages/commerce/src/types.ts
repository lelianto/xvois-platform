import type { Money } from "@xvois/compiler";
import type { Quote } from "@xvois/trust";

/** Test orders only: no state here means that money moved (ADR-006, D9 in the improvement plan). */
export const ORDER_STATES = [
  "quoted",
  "consent_requested",
  "consent_granted",
  "accepted",
  "fulfilled",
  "completed",
  "declined",
  "canceled",
  "expired",
  "disputed",
] as const;
export type OrderState = (typeof ORDER_STATES)[number];

export type OrderActorKind = "buyer" | "seller" | "human" | "system";

export interface OrderActor {
  kind: OrderActorKind;
  /** Always taken from the authenticated caller, never from request input. */
  id: string;
}

export interface OrderEvent {
  state: OrderState;
  at: string;
  actor: OrderActor;
  note?: string;
}

/** How consent was given. Always bound to one quote by id and hash. */
export interface OrderConsent {
  quoteId: string;
  quoteHash: string;
  method: "human" | "mandate";
  mandateId?: string;
  grantedAt: string;
  /** Compact Ed25519 token made by the consent signer in @xvois/trust. */
  token: string;
}

export interface Order {
  /** sha256(buyerId + ":" + idempotencyKey), hex. */
  id: string;
  test: true;
  buyerId: string;
  sellerDomain: string;
  quote: Quote;
  /** sha256 of the canonical signed quote, signature included. */
  quoteHash: string;
  requestHash: string;
  state: OrderState;
  consent?: OrderConsent;
  mandateId?: string;
  /** UTC month whose mandate usage this order counts against, as YYYY-MM. */
  mandatePeriod?: string;
  acceptBy: string;
  fulfillBy: string;
  reviewBy?: string;
  receipt?: string;
  createdAt: string;
  updatedAt: string;
  /** Test orders are removed after 7 days. */
  deleteAfter: string;
  events: OrderEvent[];
}

/** Signed by a human. Usage is stored apart, keyed by `${mandateId}:${YYYY-MM}`. */
export interface Mandate {
  version: "xvois-mandate-v1";
  id: string;
  buyerId: string;
  maxPerOrder: Money;
  maxPerMonth: Money;
  allowedSellers: string[];
  allowedOffers: string[];
  issuedAt: string;
  expiresAt: string;
  signature: { alg: "ed25519"; keyId: string; value: string };
}
