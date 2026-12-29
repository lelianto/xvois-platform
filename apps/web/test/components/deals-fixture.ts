import type { BuyerDeal, DealEstimate, DealOffer, DealPrice, OwnerDeal, OwnerDeals } from "@xvois/onboarding/contract";
import { DOMAIN } from "./sites-fixture";

const usd = (amount: number) => ({ amount, currency: "USD" });

export const dealOffer = (change: Partial<DealOffer> = {}): DealOffer => ({
  offerId: "team",
  title: "Team plan",
  unit: "user",
  monthly: true,
  yearly: true,
  maxQuantity: 500,
  ...change,
});

/** 100.00 for each user and month. */
export const price = (quantity: number, payment: DealPrice["payment"], discountBps = 0): DealPrice => {
  const list = 10_000 * quantity * (payment === "yearly" ? 12 : 1);
  const after = (amount: number) => (amount * (10_000 - discountBps)) / 10_000;
  return { quantity, payment, discountBps, list: usd(list), total: usd(after(list)), perUnit: usd(after(10_000)), open: [] };
};

const yearly = { quantity: 40, payment: "yearly" as const, discountBps: 1_000, reachesTarget: false, price: price(40, "yearly", 1_000) };

export const estimate = (change: Partial<DealEstimate> = {}): DealEstimate => ({
  offerId: "team",
  title: "Team plan",
  unit: "user",
  monthly: true,
  price: price(40, "monthly"),
  better: [yearly],
  ...change,
});

const base = {
  domain: DOMAIN,
  seller: "Harbor Hotel",
  offerId: "team",
  title: "Team plan",
  unit: "user",
  monthly: true,
  status: "offered" as const,
  price: price(40, "monthly"),
  decidedBy: "rules" as const,
  createdAt: "2026-12-27T08:00:00.000Z",
  updatedAt: "2026-12-27T08:00:00.000Z",
  validUntil: "2027-01-03T08:00:00.000Z",
  history: [],
};

export const buyerDeal = (change: Partial<BuyerDeal> = {}): BuyerDeal => ({
  ...base,
  better: [yearly],
  yearly: true,
  maxQuantity: 500,
  asksLeft: 3,
  ...change,
});

export const ownerDeal = (change: Partial<OwnerDeal> = {}): OwnerDeal => ({
  ...base,
  id: "d1",
  buyer: { contact: "buyer@team.example", name: "Sari", note: "We start in March." },
  ...change,
});

export const ownerDeals = (change: Partial<OwnerDeals> = {}): OwnerDeals => ({
  deals: [],
  rules: [],
  stopped: [],
  offers: [{ offerId: "team", title: "Team plan", monthly: true, price: usd(10_000) }],
  ...change,
});
