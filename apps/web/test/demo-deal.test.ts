import { offerSchema } from "@xvois/compiler";
import { priceOffer } from "@xvois/trust";
import { describe, expect, it } from "vitest";
import {
  askSeller,
  agree,
  changeTerms,
  DEMO_OFFER,
  DEMO_RULE,
  DEMO_SELLER,
  decide,
  demoPath,
  demoTermsOf,
  openDemo,
  priceDemo,
  signDemo,
} from "../lib/demo-deal.js";
import { checkQuote } from "../lib/quote-check.js";

const NOW = Date.parse("2027-01-05T10:00:00Z");
const fifty = { quantity: 50, payment: "monthly" } as const;
const fiftyYearly = { quantity: 50, payment: "yearly" } as const;

/** The same offer, for the code that prices real deals. */
const realOffer = () => {
  const at = new Date(NOW).toISOString();
  return offerSchema.parse({
    schemaVersion: "0.2.0",
    id: DEMO_OFFER.id,
    revision: 1,
    kind: "service",
    title: DEMO_OFFER.title,
    description: DEMO_OFFER.title,
    price: {
      priceType: "fixed",
      amount: { amount: DEMO_OFFER.amount, currency: DEMO_OFFER.currency },
      billingUnit: "per_month",
      tax: { treatment: "included" },
      fees: [],
    },
    availability: { state: "in_stock", checkedAt: at },
    terms: { notes: [] },
    requestSchema: {},
    source: { adapter: "example", url: `https://${DEMO_SELLER}/`, sourceKey: "example" },
    evidence: [{ type: "owner", note: "Example", observedAt: at }],
    confidence: 1,
    observedAt: at,
    validUntil: new Date(NOW + 86_400_000).toISOString(),
    status: "owner_confirmed",
  });
};

describe("the example deal", () => {
  it("asks the same price as the code for real sellers, for every kind of terms", () => {
    const offer = realOffer();
    for (const quantity of [1, 40, 49, 50, 99, 200]) {
      for (const payment of ["monthly", "yearly"] as const) {
        const price = priceDemo({ quantity, payment }).price!;
        const real = priceOffer({
          offer,
          request: { quantity: quantity * (payment === "yearly" ? 12 : 1) },
          siteUrl: `https://${DEMO_SELLER}/`,
          now: new Date(NOW).toISOString(),
          ...(price.discountBps > 0 ? { discount: { bps: price.discountBps, label: "x" } } : {}),
        });
        expect(price.total, `${quantity} ${payment}`).toEqual(real.totals.total);
      }
    }
  });

  it("gives a discount only for a commitment, and shows what it takes", () => {
    const { price, better } = priceDemo({ quantity: 40, payment: "monthly" });
    expect(price?.discountBps).toBe(0);
    expect(better.map(({ quantity, payment, discountBps }) => [quantity, payment, discountBps])).toEqual([
      [50, "monthly", 500],
      [40, "yearly", 1_000],
    ]);
    expect(priceDemo(fiftyYearly).price?.discountBps).toBe(DEMO_RULE.maxDiscountBps);
  });

  it("gives no price of its own above the largest quantity", () => {
    const terms = { quantity: DEMO_RULE.maxQuantity + 1, payment: "monthly" } as const;
    expect(priceDemo(terms).price).toBeUndefined();
    const deal = openDemo(terms);
    expect(deal).toMatchObject({ status: "asked", decidedBy: "nobody" });
    expect(() => agree(deal, deal.price.total.amount)).toThrow(/seller/i);
  });

  it("asks the owner outside the rules, and keeps the earlier price open meanwhile", () => {
    const asked = askSeller(openDemo(fiftyYearly), 1_600);
    expect(asked).toMatchObject({ status: "asked", decidedBy: "rules", target: { amount: 1_600 } });
    expect(agree(asked, asked.price.total.amount).status).toBe("accepted");
    const offered = decide(asked, { do: "offer", discountBps: 1_800 });
    expect(offered).toMatchObject({ status: "offered", decidedBy: "owner", price: { discountBps: 1_800, perUnit: { amount: 1_640 } } });
    expect(offered.target).toBeUndefined();
    expect(decide(asked, { do: "keep" })).toMatchObject({ status: "offered", price: { discountBps: 1_500 } });
  });

  it("refuses to agree to a total that is not on the screen, and to change a deal that is closed", () => {
    const deal = openDemo(fifty);
    expect(() => agree(deal, deal.price.total.amount - 1)).toThrow(/changed/i);
    const done = agree(deal, deal.price.total.amount);
    expect(() => changeTerms(done, fiftyYearly)).toThrow(/closed/i);
    expect(() => askSeller(done, 1)).toThrow(/closed/i);
    expect(() => decide(done, { do: "keep" })).toThrow(/closed/i);
  });

  it("takes the terms from its address, and nothing else", () => {
    expect(demoTermsOf(new URL(demoPath(fiftyYearly), "https://x.example").searchParams)).toEqual(fiftyYearly);
    for (const query of ["", "quantity=0&payment=monthly", "quantity=5&payment=never", "quantity=1e9&payment=monthly"]) {
      expect(demoTermsOf(new URLSearchParams(query)), query).toBeUndefined();
    }
  });

  it("lets the buyer ask three times", () => {
    let deal = openDemo(fifty);
    for (let times = 0; times < 3; times += 1) deal = decide(askSeller(deal, 1_000), { do: "keep" });
    expect(() => askSeller(deal, 1_000)).toThrow(/three/i);
  });

  it("signs the price, and a changed total fails the same check that real quotes pass", async () => {
    const { quote, publicKey } = await signDemo(openDemo(fifty), NOW);
    const expected = { domain: DEMO_SELLER, offerId: DEMO_OFFER.id };
    expect(await checkQuote(quote, { publicKey, now: NOW, expected })).toEqual({ status: "verified" });
    const changed = structuredClone(quote);
    changed.totals.total.amount -= 1;
    expect((await checkQuote(changed, { publicKey, now: NOW, expected })).status).toBe("invalid");
    expect((await checkQuote(quote, { publicKey, now: NOW + 3_600_001, expected })).status).toBe("expired");
  });
});
