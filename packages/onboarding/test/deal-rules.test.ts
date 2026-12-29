import { describe, expect, it } from "vitest";
import type { DealRule } from "../src/contract.js";
import { betterTerms, dealRuleSchema, discountFor, isWithinRule } from "../src/deal-rules.js";

const rule: DealRule = {
  offerId: "pro",
  unit: "user",
  volume: [
    { from: 50, discountBps: 500 },
    { from: 200, discountBps: 800 },
  ],
  yearlyBps: 1_000,
  maxDiscountBps: 1_500,
  maxQuantity: 500,
};
/** 100,000 a month for each user. */
const price = ({ quantity, payment }: { quantity: number; payment: "monthly" | "yearly" }) => {
  const list = 100_000 * quantity;
  return (list * (10_000 - discountFor(rule, { quantity, payment }))) / 10_000;
};

describe("a discount is an exchange", () => {
  it("gives nothing for nothing", () => {
    expect(discountFor(rule, { quantity: 1, payment: "monthly" })).toBe(0);
    expect(discountFor(rule, { quantity: 49, payment: "monthly" })).toBe(0);
  });

  it("adds quantity and a year in advance, and stops at the limit of the owner", () => {
    expect(discountFor(rule, { quantity: 50, payment: "monthly" })).toBe(500);
    expect(discountFor(rule, { quantity: 10, payment: "yearly" })).toBe(1_000);
    expect(discountFor(rule, { quantity: 50, payment: "yearly" })).toBe(1_500);
    expect(discountFor(rule, { quantity: 200, payment: "yearly" })).toBe(1_500);
  });

  it("gives the same answer however often somebody asks", () => {
    const asked = Array.from({ length: 50 }, () => discountFor(rule, { quantity: 60, payment: "monthly" }));
    expect(new Set(asked)).toEqual(new Set([500]));
  });

  it("knows which quantities the agent may answer alone", () => {
    expect(isWithinRule(rule, { quantity: 500, payment: "yearly" })).toBe(true);
    expect(isWithinRule(rule, { quantity: 501, payment: "monthly" })).toBe(false);
    expect(isWithinRule({ ...rule, yearlyBps: undefined }, { quantity: 1, payment: "yearly" })).toBe(false);
  });
});

describe("terms that give a better price", () => {
  it("answers a target with the smallest commitment that reaches it", () => {
    const found = betterTerms(rule, { quantity: 40, payment: "monthly" }, { target: 90_000, list: 100_000 });
    expect(found[0]).toEqual({ quantity: 40, payment: "yearly", discountBps: 1_000, reachesTarget: true });
    expect(price(found[0]!) / 40).toBeLessThanOrEqual(90_000);
  });

  it("says when no terms reach the target, and still shows the best ones", () => {
    const found = betterTerms(rule, { quantity: 40, payment: "monthly" }, { target: 80_000, list: 100_000 });
    expect(found.length).toBeGreaterThan(0);
    expect(found.every(({ reachesTarget }) => !reachesTarget)).toBe(true);
  });

  it("offers a small number of real improvements only", () => {
    const now = { quantity: 40, payment: "monthly" as const };
    const found = betterTerms(rule, now, { list: 100_000 });
    expect(found.length).toBeLessThanOrEqual(2);
    for (const terms of found) expect(terms.discountBps).toBeGreaterThan(discountFor(rule, now));
    expect(betterTerms(rule, { quantity: 200, payment: "yearly" }, { list: 100_000 })).toEqual([]);
  });
});

describe("what an owner may set", () => {
  const wrong = (change: Partial<DealRule>) => dealRuleSchema.safeParse({ ...rule, ...change }).success;
  it("takes a complete rule", () => expect(dealRuleSchema.parse(rule)).toEqual(rule));
  it("refuses a limit of everything, steps out of order, and steps above the limit", () => {
    expect(wrong({ maxDiscountBps: 10_000 })).toBe(false);
    expect(
      wrong({
        volume: [
          { from: 200, discountBps: 800 },
          { from: 50, discountBps: 500 },
        ],
      }),
    ).toBe(false);
    expect(
      wrong({
        volume: [
          { from: 50, discountBps: 800 },
          { from: 200, discountBps: 500 },
        ],
      }),
    ).toBe(false);
    expect(wrong({ volume: [{ from: 50, discountBps: 1_600 }] })).toBe(false);
    expect(wrong({ yearlyBps: 1_600 })).toBe(false);
    expect(wrong({ volume: [{ from: 600, discountBps: 100 }] })).toBe(false);
    expect(wrong({ unit: "" })).toBe(false);
  });
});
