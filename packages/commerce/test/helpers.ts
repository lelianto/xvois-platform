import { createPublicKey, generateKeyPairSync, type KeyObject } from "node:crypto";
import { MemoryStore } from "@xvois/store";
import {
  createCompactSigner,
  createEd25519QuoteSigner,
  hashActionArguments,
  hashQuote,
  signQuote,
  verifyQuote,
  type CompactSigner,
  type Quote,
} from "@xvois/trust";
import { XvoisError } from "@xvois/shared";
import { OrderService, signMandate, type Mandate, type MandateTerms, type Order, type OrderServiceOptions } from "../src/index.js";

export const START = "2027-01-01T00:00:00.000Z";
export const BUYER = "buyer-1";
export const HUMAN = "human-1";
export const SELLER = "shop.example";

export interface TestKey {
  privateKey: KeyObject;
  /** Raw 32 bytes, base64url, as published in xvois-keys.json. */
  publicKey: string;
}

export function makeKey(): TestKey {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { privateKey, publicKey: (publicKey.export({ format: "jwk" }) as { x: string }).x };
}

export class Clock {
  private ms: number;
  constructor(start = START) {
    this.ms = Date.parse(start);
  }
  now = (): string => new Date(this.ms).toISOString();
  advance(ms: number): void {
    this.ms += ms;
  }
  set(at: string): void {
    this.ms = Date.parse(at);
  }
}

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export interface QuoteOverrides {
  quoteId?: string;
  issuedAt?: string;
  ttlMs?: number;
  total?: number;
  currency?: string;
  domain?: string;
  offerId?: string;
  priceBasis?: "firm" | "indicative";
}

export function draftQuote(overrides: QuoteOverrides = {}): Omit<Quote, "signature"> {
  const issuedAt = overrides.issuedAt ?? START;
  const currency = overrides.currency ?? "IDR";
  const money = (amount: number) => ({ amount, currency });
  const total = overrides.total ?? 100_000;
  const domain = overrides.domain ?? SELLER;
  const args = { quantity: 1 };
  return {
    schemaVersion: "0.2.0",
    quoteId: overrides.quoteId ?? "q_1",
    issuedAt,
    validUntil: new Date(Date.parse(issuedAt) + (overrides.ttlMs ?? 15 * MINUTE)).toISOString(),
    merchant: { domain, siteUrl: `https://${domain}/`, verified: true },
    offer: { id: overrides.offerId ?? "day_pass", revision: 1, fingerprint: "a".repeat(64), priceType: "fixed" },
    request: { args, hash: hashActionArguments(args) },
    priceBasis: overrides.priceBasis ?? "firm",
    basisReasons: [],
    issuer: { name: "XVOIS", keyId: "seller-1" },
    lineItems: [
      { id: "item_1", label: "Day pass", kind: "item", billingUnit: "once", quantity: 1, unitAmount: money(total), amount: money(total) },
    ],
    totals: { subtotal: money(total), discount: money(0), tax: money(0), fees: money(0), shipping: money(0), total: money(total) },
    terms: { notes: [] },
    conditions: [],
  };
}

export function makeOrder(overrides: Partial<Order> = {}): Order {
  const quote: Quote = { ...draftQuote(), signature: { alg: "ed25519", keyId: "seller", value: "unsigned" } };
  return {
    id: "b".repeat(64),
    test: true,
    buyerId: BUYER,
    sellerDomain: SELLER,
    quote,
    quoteHash: hashQuote(quote),
    requestHash: "c".repeat(64),
    state: "quoted",
    acceptBy: "2027-01-02T00:00:00.000Z",
    fulfillBy: "2027-01-04T00:00:00.000Z",
    createdAt: START,
    updatedAt: START,
    deleteAfter: "2027-01-08T00:00:00.000Z",
    events: [{ state: "quoted", at: START, actor: { kind: "buyer", id: BUYER } }],
    ...overrides,
  };
}

export interface World {
  clock: Clock;
  store: MemoryStore;
  service: OrderService;
  sellerKey: TestKey;
  consentKey: TestKey;
  personKey: TestKey;
  personSigner: CompactSigner;
  quote(overrides?: QuoteOverrides): Promise<Quote>;
  mandate(overrides?: Partial<MandateTerms>): Promise<Mandate>;
}

export function makeWorld(options: Partial<OrderServiceOptions> = {}): World {
  const clock = new Clock();
  const store = new MemoryStore();
  const sellerKey = makeKey();
  const consentKey = makeKey();
  const personKey = makeKey();
  const sellerPublic = { key: { kty: "OKP", crv: "Ed25519", x: sellerKey.publicKey }, format: "jwk" as const };
  const quoteSigner = createEd25519QuoteSigner(sellerKey.privateKey, "seller-1");
  const personSigner = createCompactSigner(personKey.privateKey, "person-1");
  const service = new OrderService({
    store,
    now: clock.now,
    verifyQuote: async (quote) => {
      const result = verifyQuote(quote, { now: clock.now(), publicKey: createPublicKey(sellerPublic) });
      if (!result.quote) throw new XvoisError("QUOTE_SIGNATURE_INVALID", result.reasons.join(" "));
      return result.quote;
    },
    consentSigner: createCompactSigner(consentKey.privateKey, "xvois-1"),
    approvalBaseUrl: "https://xvois.example/orders",
    mandatePublicKey: async ({ keyId, buyerId }) => (keyId === "person-1" && buyerId === BUYER ? personKey.publicKey : undefined),
    ...options,
  });
  return {
    clock,
    store,
    service,
    sellerKey,
    consentKey,
    personKey,
    personSigner,
    quote: (overrides = {}) => signQuote(draftQuote({ issuedAt: clock.now(), ...overrides }), quoteSigner),
    mandate: (overrides = {}) => signMandate({ ...mandateTerms(), ...overrides }, personSigner),
  };
}

export function mandateTerms(): MandateTerms {
  return {
    version: "xvois-mandate-v1",
    id: "mandate-1",
    buyerId: BUYER,
    maxPerOrder: { amount: 150_000, currency: "IDR" },
    maxPerMonth: { amount: 250_000, currency: "IDR" },
    allowedSellers: [SELLER],
    allowedOffers: ["day_pass"],
    issuedAt: START,
    expiresAt: "2027-06-01T00:00:00.000Z",
  };
}

export function tokenFrom(approvalUrl: string | undefined): string {
  const token = new URLSearchParams(new URL(approvalUrl ?? "missing:").hash.slice(1)).get("token");
  if (!token) throw new Error("The approval URL has no token.");
  return token;
}
