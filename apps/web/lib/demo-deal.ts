import type { BetterTerms, DealMoney, DealPrice, DealRule, DealTerms } from "@xvois/onboarding/contract";
import { betterTerms, discountFor, isWithinRule } from "@xvois/onboarding/deal-rules";
import type { Quote } from "@xvois/trust";
import { canonicalStringify } from "@xvois/trust/canonical";
import { parseQuantity } from "./deal-text";

/**
 * An example deal that one visitor plays from both sides. It uses the discount rules of real deals, but runs in the browser:
 * nothing is sent, nothing is stored on a server, and nobody is asked for a contact.
 */

/** Reserved for examples (RFC 2606), so it can never be a real shop. */
export const DEMO_SELLER = "team-tools.example";
export const DEMO_NAME = "Team Tools (example)";
export const DEMO_PATH = "/demo/deal";
export const DEMO_OFFER = { id: "team_plan", title: "Team plan", amount: 2_000, currency: "USD", unit: "user" } as const;
export const DEMO_RULE: DealRule = {
  offerId: DEMO_OFFER.id,
  unit: DEMO_OFFER.unit,
  volume: [{ from: 50, discountBps: 500 }],
  yearlyBps: 1_000,
  maxDiscountBps: 1_500,
  maxQuantity: 200,
};

const MONTHS = 12;
const MAX_ASKS = 3;
const QUOTE_MS = 3_600_000;

export interface DemoEvent {
  by: "buyer" | "agent" | "owner";
  what: "offered" | "asked" | "kept" | "accepted";
  money?: DealMoney;
}

export interface DemoDeal {
  status: "offered" | "asked" | "accepted";
  price: DealPrice;
  decidedBy: "rules" | "owner" | "nobody";
  /** The price for one unit that the buyer asked for, until the seller answers. */
  target?: DealMoney;
  asks: number;
  history: DemoEvent[];
}

const money = (amount: number): DealMoney => ({ amount, currency: DEMO_OFFER.currency });
/** Rounded down, as in `priceOffer`, so a price never goes below what the seller allowed. */
const discountOf = (amount: number, bps: number) => Number((BigInt(amount) * BigInt(bps)) / 10_000n);

function priceWith({ quantity, payment }: DealTerms, discountBps: number): DealPrice {
  const list = DEMO_OFFER.amount * quantity * (payment === "yearly" ? MONTHS : 1);
  return {
    quantity,
    payment,
    discountBps,
    list: money(list),
    total: money(list - discountOf(list, discountBps)),
    perUnit: money(DEMO_OFFER.amount - discountOf(DEMO_OFFER.amount, discountBps)),
    open: [],
  };
}

/** Without `price`, only the seller can answer. */
export function priceDemo(terms: DealTerms): { price?: DealPrice; better: Array<BetterTerms & { price: DealPrice }> } {
  if (!isWithinRule(DEMO_RULE, terms)) return { better: [] };
  return {
    price: priceWith(terms, discountFor(DEMO_RULE, terms)),
    better: betterTerms(DEMO_RULE, terms, { list: DEMO_OFFER.amount }).map((better) => ({
      ...better,
      price: priceWith(better, better.discountBps),
    })),
  };
}

function answer(terms: DealTerms): Pick<DemoDeal, "status" | "price" | "decidedBy"> & { event: DemoEvent } {
  const { price } = priceDemo(terms);
  return price
    ? { status: "offered", decidedBy: "rules", price, event: { by: "agent", what: "offered", money: price.total } }
    : { status: "asked", decidedBy: "nobody", price: priceWith(terms, 0), event: { by: "buyer", what: "asked" } };
}

function mustBeOpen(deal: DemoDeal): void {
  if (deal.status === "accepted") throw new Error("This deal is closed, so it cannot change any more.");
}

export function openDemo(terms: DealTerms): DemoDeal {
  const { event, ...made } = answer(terms);
  return { ...made, asks: 0, history: [event] };
}

export function changeTerms(deal: DemoDeal, terms: DealTerms): DemoDeal {
  mustBeOpen(deal);
  const { event, ...made } = answer(terms);
  return { ...made, asks: deal.asks, history: [...deal.history, event] };
}

/** `target` is the price for one unit, in cents. */
export function askSeller(deal: DemoDeal, target: number): DemoDeal {
  mustBeOpen(deal);
  if (deal.asks >= MAX_ASKS) throw new Error("You asked three times. Agree to a price, or change the terms.");
  return {
    ...deal,
    status: "asked",
    target: money(target),
    asks: deal.asks + 1,
    history: [...deal.history, { by: "buyer", what: "asked", money: money(target) }],
  };
}

/** `total` is what the buyer saw. */
export function agree(deal: DemoDeal, total: number): DemoDeal {
  mustBeOpen(deal);
  if (deal.decidedBy === "nobody") throw new Error("The seller has not answered yet, so there is no price to agree to.");
  if (total !== deal.price.total.amount) throw new Error("The price changed. Look at it again.");
  const { target: _target, ...rest } = deal;
  return { ...rest, status: "accepted", history: [...deal.history, { by: "buyer", what: "accepted", money: deal.price.total }] };
}

/** What a person at the seller decides. No agent can call this. */
export function decide(deal: DemoDeal, step: { do: "offer"; discountBps: number } | { do: "keep" }): DemoDeal {
  mustBeOpen(deal);
  const { target: _target, ...rest } = deal;
  if (step.do === "offer") {
    const price = priceWith(deal.price, step.discountBps);
    const event: DemoEvent = { by: "owner", what: "offered", money: price.total };
    return { ...rest, status: "offered", decidedBy: "owner", price, history: [...deal.history, event] };
  }
  const decidedBy = deal.decidedBy === "nobody" ? "owner" : deal.decidedBy;
  return { ...rest, status: "offered", decidedBy, history: [...deal.history, { by: "owner", what: "kept", money: deal.price.total }] };
}

const toBase64Url = (bytes: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

async function sha256(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalStringify(value)));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A quote in the format of real ones, signed with a key made for this one signature. The private key cannot be read. */
export async function signDemo(deal: DemoDeal, now = Date.now()): Promise<{ quote: Quote; publicKey: string }> {
  const { price } = deal;
  const args = { quantity: price.quantity * (price.payment === "yearly" ? MONTHS : 1) };
  const discount = price.list.amount - price.total.amount;
  const keyId = "demo-key";
  const unsigned: Omit<Quote, "signature"> = {
    schemaVersion: "0.2.0",
    quoteId: `q_demo_${crypto.randomUUID()}`,
    issuedAt: new Date(now).toISOString(),
    validUntil: new Date(now + QUOTE_MS).toISOString(),
    issuer: { name: "XVOIS example", keyId },
    merchant: { domain: DEMO_SELLER, siteUrl: `https://${DEMO_SELLER}/`, verified: false },
    offer: { id: DEMO_OFFER.id, revision: 1, fingerprint: await sha256(DEMO_OFFER), priceType: "fixed" },
    request: { args, hash: await sha256(args) },
    priceBasis: "firm",
    basisReasons: [],
    lineItems: [
      {
        id: "item_1",
        label: DEMO_OFFER.title,
        kind: "item",
        quantity: args.quantity,
        billingUnit: "per_month",
        unitAmount: money(DEMO_OFFER.amount),
        amount: price.list,
      },
      ...(discount > 0
        ? [{ id: "discount_1", label: "Discount for these terms", kind: "discount" as const, quantity: 1, amount: money(-discount) }]
        : []),
    ],
    totals: { subtotal: price.list, discount: money(discount), tax: money(0), fees: money(0), shipping: money(0), total: price.total },
    terms: { notes: ["An example. Nothing is for sale."] },
    conditions: [],
  };
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"])) as CryptoKeyPair;
  const signature = await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, new TextEncoder().encode(canonicalStringify(unsigned)));
  return {
    quote: { ...unsigned, signature: { alg: "ed25519", keyId, value: toBase64Url(signature) } },
    publicKey: toBase64Url(await crypto.subtle.exportKey("raw", pair.publicKey)),
  };
}

/** The example with these terms. They are in the address, because they are nobody's secret. */
export const demoPath = ({ quantity, payment }: DealTerms): string =>
  `${DEMO_PATH}?${new URLSearchParams({ quantity: String(quantity), payment })}`;

export function demoTermsOf(query: Pick<URLSearchParams, "get">): DealTerms | undefined {
  const quantity = parseQuantity(query.get("quantity") ?? "");
  const payment = query.get("payment");
  return quantity && (payment === "monthly" || payment === "yearly") ? { quantity, payment } : undefined;
}
