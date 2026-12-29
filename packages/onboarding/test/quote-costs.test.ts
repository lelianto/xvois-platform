import type { Offer } from "@xvois/compiler";
import { createOfferApproval, priceOffer } from "@xvois/trust";
import { describe, expect, it } from "vitest";
import { approvalInputSchema, applyStatements } from "../src/statements.js";

const at = "2026-12-28T00:00:00.000Z";
const validUntil = "2026-12-29T00:00:00.000Z";
const siteUrl = "https://shop.example/";
const offer: Offer = {
  schemaVersion: "0.2.0",
  id: "offer_lamp",
  revision: 1,
  kind: "product",
  title: "Lamp",
  price: {
    priceType: "fixed",
    billingUnit: "once",
    amount: { amount: 8_000, currency: "USD" },
    tax: { treatment: "excluded" },
    fees: [{ kind: "processing", label: "Processing fee", paidBy: "unknown" }],
  },
  availability: { state: "unknown", checkedAt: at },
  terms: { notes: [] },
  requestSchema: {},
  source: { adapter: "page_text", url: siteUrl, sourceKey: "lamp" },
  evidence: [],
  confidence: 1,
  observedAt: at,
  validUntil,
  status: "discovered",
};

function approveCosts(input: unknown[], offers = [offer]) {
  const { statements } = approvalInputSchema.parse({ pages: [], offers: [], statements: input });
  return applyStatements(offers, statements, { siteUrl, at, validUntil });
}

const tax = { kind: "tax", offerId: offer.id, included: false, ratePercent: 10 };
const fee = { kind: "fee", offerId: offer.id, feeKind: "processing", paidBy: "buyer", amount: 200 };

describe("costs confirmed by a seller", () => {
  it("can complete a firm quote, including the cost basis the seller approved", () => {
    const { offers, conflicts } = approveCosts([tax, fee]);
    expect(conflicts).toEqual([]);
    const [complete] = offers;
    expect(complete).toBeDefined();
    if (!complete) throw new Error("Expected the completed offer.");
    const approval = createOfferApproval({
      offer: complete,
      siteUrl,
      owner: "Test seller",
      domainVerification: { domain: "shop.example", method: "well-known", tokenHash: "a".repeat(64), verifiedAt: at },
      now: at,
      expiresAt: validUntil,
    });
    const quote = priceOffer({ offer: complete, approval, siteUrl, request: {}, now: at });
    expect(quote).toMatchObject({
      priceBasis: "firm",
      basisReasons: [],
      totals: { subtotal: { amount: 8_000 }, tax: { amount: 800 }, fees: { amount: 200 }, total: { amount: 9_000, currency: "USD" } },
    });
    // The owner gives the fee for one unit, so five units have five fees.
    const five = priceOffer({ offer: complete, approval, siteUrl, request: { quantity: 5 }, now: at });
    expect(five).toMatchObject({
      priceBasis: "firm",
      totals: { subtotal: { amount: 40_000 }, tax: { amount: 4_000 }, fees: { amount: 1_000 }, total: { amount: 45_000 } },
    });
    expect(five.lineItems.at(-1)).toMatchObject({ kind: "fee", quantity: 5, unitAmount: { amount: 200 }, amount: { amount: 1_000 } });
  });

  it("rejects duplicate confirmations and conflicts with published costs", () => {
    const published = {
      ...offer,
      price: {
        ...offer.price,
        tax: { treatment: "excluded" as const, ratePercent: 8 },
        fees: [{ ...offer.price.fees[0]!, paidBy: "seller" as const }],
      },
    };
    const { offers, conflicts } = approveCosts([tax, fee], [published]);
    expect(offers).toEqual([published]);
    expect(conflicts).toHaveLength(2);
    expect(approveCosts([fee, fee]).conflicts).toHaveLength(1);
    expect(approveCosts([{ ...fee, paidBy: "seller", amount: undefined }]).offers[0]?.price.fees[0]?.paidBy).toBe("seller");
  });
});
