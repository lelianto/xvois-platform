import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { OFFERS_SCHEMA_VERSION, parseOffer, type Offer } from "@xvois/compiler";
import {
  createEd25519QuoteSigner,
  createOfferApproval,
  hashQuote,
  issueQuote,
  parseOfferApprovals,
  priceOffer,
  validateQuote,
  verifyOfferApproval,
  verifyQuote,
  type IssueQuoteInput,
  type OwnerApproval,
} from "../src/index.js";

const NOW = "2026-12-21T00:00:00.000Z";
const SITE = "https://shop.example/";
const DOMAIN_RECORD = { domain: "shop.example", method: "well-known" as const, tokenHash: "a".repeat(64), verifiedAt: NOW };
const usd = (amount: number) => ({ amount, currency: "USD" });

function makeOffer(price: Record<string, unknown> = {}, overrides: Record<string, unknown> = {}): Offer {
  return parseOffer({
    schemaVersion: OFFERS_SCHEMA_VERSION,
    id: "offer_day_pass",
    revision: 1,
    kind: "product",
    title: "Day pass",
    description: "One day at the harbor.",
    price: { priceType: "fixed", billingUnit: "per_month", amount: usd(1000), tax: { treatment: "included" }, ...price },
    availability: { state: "in_stock", checkedAt: NOW },
    terms: { cancellation: "Cancel any time." },
    requestSchema: {},
    source: { adapter: "schema_org", url: "https://shop.example/pricing", sourceKey: "DAY-1" },
    evidence: [{ type: "page", url: "https://shop.example/pricing", note: "Price.", observedAt: NOW }],
    confidence: 0.9,
    observedAt: NOW,
    validUntil: "2027-01-20T00:00:00.000Z",
    status: "owner_confirmed",
    ...overrides,
  });
}

function approve(offer: Offer, options: { siteUrl?: string; expiresAt?: string } = {}): OwnerApproval {
  const siteUrl = options.siteUrl ?? SITE;
  return createOfferApproval({
    offer,
    siteUrl,
    owner: "Ada",
    domainVerification: { ...DOMAIN_RECORD, domain: new URL(siteUrl).hostname },
    now: NOW,
    ...(options.expiresAt ? { expiresAt: options.expiresAt } : {}),
  });
}

function input(offer: Offer = makeOffer(), overrides: Partial<IssueQuoteInput> = {}): IssueQuoteInput {
  return { offer, request: {}, siteUrl: SITE, approval: approve(offer), now: NOW, ...overrides };
}

const refusal = (value: IssueQuoteInput): string | undefined => {
  try {
    priceOffer(value);
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
};

describe("priceOffer", () => {
  it("prices an approved offer with known tax and fees as firm", () => {
    const offer = makeOffer();
    const quote = priceOffer(input(offer, { request: { quantity: 3 }, workspaceId: "ws_1" }));
    expect(quote).toMatchObject({
      schemaVersion: "0.2.0",
      priceBasis: "firm",
      basisReasons: [],
      merchant: { domain: "shop.example", siteUrl: SITE, verified: true, workspaceId: "ws_1" },
      lineItems: [{ kind: "item", quantity: 3, billingUnit: "per_month", unitAmount: usd(1000), amount: usd(3000) }],
      totals: { subtotal: usd(3000), tax: usd(0), fees: usd(0), total: usd(3000) },
      terms: { cancellation: "Cancel any time." },
      validUntil: "2026-12-21T00:15:00.000Z",
    });
    expect(quote.approvalRef).toMatch(/^[a-f0-9]{64}$/);
  });

  it("is pure: the same input gives the same quote", () => {
    expect(priceOffer(input())).toEqual(priceOffer(input()));
  });

  it("adds a stated tax rate and stated buyer fees", () => {
    const offer = makeOffer({
      tax: { treatment: "excluded", ratePercent: 11 },
      fees: [
        { kind: "payment", label: "Card fee", paidBy: "buyer", ratePercent: 2.5 },
        { kind: "service", label: "Service fee", paidBy: "buyer", amount: usd(50) },
        { kind: "platform", label: "Platform fee", paidBy: "seller" },
      ],
    });
    const quote = priceOffer(input(offer));
    expect(quote.priceBasis).toBe("firm");
    expect(quote.totals).toMatchObject({ subtotal: usd(1000), tax: usd(110), fees: usd(75), total: usd(1185) });
    expect(quote.lineItems.filter((line) => line.kind === "fee").map((line) => line.label)).toEqual(["Card fee", "Service fee"]);
  });

  it("rounds a percentage half up without floating point drift", () => {
    const offer = makeOffer({ amount: usd(1000), tax: { treatment: "excluded", ratePercent: 4.35 } });
    expect(priceOffer(input(offer)).totals.tax).toEqual(usd(44));
  });

  it.each([
    ["unknown tax", { tax: { treatment: "unknown" } }, {}, /tax/i],
    ["excluded tax without a rate", { tax: { treatment: "excluded" } }, {}, /tax/i],
    ["a buyer fee without an amount", { fees: [{ kind: "payment", label: "Payment fee", paidBy: "buyer" }] }, {}, /Payment fee/],
    [
      "a fee nobody is named for",
      { fees: [{ kind: "payment", label: "Payment fee", paidBy: "unknown", amount: usd(5) }] },
      {},
      /Payment fee/,
    ],
    [
      "a fixed fee on several units",
      { fees: [{ kind: "service", label: "Setup fee", paidBy: "buyer", amount: usd(5) }] },
      { request: { quantity: 2 } },
      /Setup fee/,
    ],
    ["request details the price does not cover", {}, { request: { color: "red" } }, /color/],
  ])("downgrades to indicative for %s", (_name, price, overrides, reason) => {
    const quote = priceOffer(input(makeOffer(price), overrides));
    expect(quote.priceBasis).toBe("indicative");
    expect(quote.basisReasons).toHaveLength(1);
    expect(quote.basisReasons[0]).toMatch(reason);
  });

  it("downgrades an unapproved offer", () => {
    const quote = priceOffer(input(makeOffer(), { approval: undefined }));
    expect(quote).toMatchObject({ priceBasis: "indicative", merchant: { verified: false } });
    expect(quote.basisReasons.join(" ")).toMatch(/not approved/i);
    expect(quote.approvalRef).toBeUndefined();
  });

  it("downgrades when the price, the domain, or the time no longer matches the approval", () => {
    const offer = makeOffer();
    const cases: Array<Partial<IssueQuoteInput>> = [
      { approval: approve(makeOffer({ amount: usd(900) })) },
      { approval: approve(offer, { siteUrl: "https://other.example/" }) },
      { approval: approve(offer, { expiresAt: "2026-12-22T00:00:00.000Z" }), now: "2026-12-23T00:00:00.000Z" },
    ];
    for (const overrides of cases) expect(priceOffer(input(offer, overrides)).priceBasis).toBe("indicative");
  });

  it("refuses an offer that cannot be sold", () => {
    const codes = {
      expired: refusal(input(makeOffer(), { now: "2027-01-20T00:00:00.000Z" })),
      outOfStock: refusal(input(makeOffer({}, { availability: { state: "out_of_stock", checkedAt: NOW } }))),
      disabled: refusal(input(makeOffer({}, { status: "disabled" }))),
      wrongDomain: refusal(input(makeOffer({}, { source: { adapter: "x", url: "https://evil.example/", sourceKey: "a" } }))),
      from: refusal(input(makeOffer({ priceType: "from", amount: undefined, minAmount: usd(5) }))),
      needsDetails: refusal(input(makeOffer({}, { requestSchema: { type: "object", properties: { guests: { type: "integer" } } } }))),
      schema: refusal(
        input(makeOffer({}, { requestSchema: { type: "object", properties: {}, additionalProperties: false } }), { request: { a: 1 } }),
      ),
      notAnObject: refusal(input(makeOffer(), { request: [1] })),
      free: refusal(input(makeOffer({ amount: usd(0) }))),
    };
    expect(codes).toEqual({
      expired: "OFFER_STALE",
      outOfStock: "OFFER_INVALID",
      disabled: "OFFER_INVALID",
      wrongDomain: "QUOTE_OFFER_MISMATCH",
      from: "QUOTE_OFFER_NOT_QUOTABLE",
      needsDetails: "QUOTE_OFFER_NOT_QUOTABLE",
      schema: "QUOTE_REQUEST_INVALID",
      notAnObject: "QUOTE_REQUEST_INVALID",
      free: "QUOTE_OFFER_NOT_QUOTABLE",
    });
  });

  it("refuses quantities that are not whole positive numbers", () => {
    for (const quantity of [0, -1, 1.5, "2", 1e20, null])
      expect(refusal(input(makeOffer(), { request: { quantity } }))).toBe("INVALID_ARGUMENTS");
  });

  it("never outlives the offer or its approval", () => {
    const offer = makeOffer({}, { validUntil: "2026-12-21T00:10:00.000Z" });
    expect(priceOffer(input(offer)).validUntil).toBe("2026-12-21T00:10:00.000Z");
    const short = approve(offer, { expiresAt: "2026-12-21T00:05:00.000Z" });
    expect(priceOffer(input(offer, { approval: short })).validUntil).toBe("2026-12-21T00:05:00.000Z");
  });
});

describe("a discount in the price", () => {
  const discount = { label: "Paid a year in advance (10%)", bps: 1000 };

  it("is a line of its own, with the terms it depends on", () => {
    const quote = priceOffer(input(makeOffer(), { request: { quantity: 3 }, discount, conditions: ["Paid a year in advance."] }));
    expect(quote).toMatchObject({
      priceBasis: "firm",
      conditions: ["Paid a year in advance."],
      totals: { subtotal: usd(3000), discount: usd(300), total: usd(2700) },
    });
    expect(quote.lineItems).toContainEqual({ id: "discount_1", label: discount.label, kind: "discount", quantity: 1, amount: usd(-300) });
  });

  it("comes off before tax and fees that are a percentage", () => {
    const offer = makeOffer({
      tax: { treatment: "excluded", ratePercent: 11 },
      fees: [{ kind: "payment", label: "Card fee", paidBy: "buyer", ratePercent: 2 }],
    });
    expect(priceOffer(input(offer, { discount })).totals).toMatchObject({
      discount: usd(100),
      tax: usd(99),
      fees: usd(18),
      total: usd(1017),
    });
  });

  it("rounds in favour of the seller, so it never goes below the limit", () => {
    expect(priceOffer(input(makeOffer({ amount: usd(999) }), { discount })).totals.discount).toEqual(usd(99));
  });

  it("still passes every check after it is signed", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const offer = makeOffer({ tax: { treatment: "excluded", ratePercent: 11 } });
    const quote = await issueQuote(input(offer, { discount }), createEd25519QuoteSigner(privateKey, "k"));
    expect(validateQuote(quote, { offer, now: NOW, publicKeyOrSecret: publicKey })).toMatchObject({ valid: true, reasons: [] });
  });

  it("refuses a discount of nothing, of everything, or of a broken number", () => {
    for (const bps of [0, -1, 10_000, 1.5, Number.NaN]) {
      expect(refusal(input(makeOffer(), { discount: { ...discount, bps } })), String(bps)).toBe("INVALID_ARGUMENTS");
    }
  });
});

describe("issueQuote", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const signer = createEd25519QuoteSigner(privateKey, "shop-2026");

  it("signs a quote that a third party can verify with the published raw key", async () => {
    const offer = makeOffer();
    const quote = await issueQuote(input(offer), signer);
    expect(quote.issuer).toEqual({ name: "XVOIS", keyId: "shop-2026" });
    const raw = publicKey.export({ format: "jwk" }).x as string;
    expect(verifyQuote(quote, { now: NOW, publicKey: raw, expected: { domain: "shop.example" } }).valid).toBe(true);
    expect(validateQuote(quote, { now: NOW, offer, publicKeyOrSecret: publicKey })).toMatchObject({ valid: true, reasons: [] });
  });

  it("gives every issued quote its own id and hash", async () => {
    const [first, second] = await Promise.all([issueQuote(input(), signer), issueQuote(input(), signer)]);
    expect(first.quoteId).not.toBe(second.quoteId);
    expect(hashQuote(first)).toMatch(/^[a-f0-9]{64}$/);
    expect(hashQuote(first)).not.toBe(hashQuote(second));
    expect(hashQuote({ ...first, signature: { ...first.signature, value: "x" } })).not.toBe(hashQuote(first));
  });

  it("produces an indicative quote that still validates", async () => {
    const offer = makeOffer({ tax: { treatment: "unknown" } });
    const quote = await issueQuote(input(offer), signer);
    expect(validateQuote(quote, { now: NOW, offer, publicKeyOrSecret: publicKey }).reasons).toEqual([]);
  });
});

describe("offer approval", () => {
  it("survives stock changes but not price, tax, or fee changes", () => {
    const approval = approve(makeOffer());
    const check = (offer: Offer) => verifyOfferApproval(offer, approval, { siteUrl: SITE, now: NOW }).valid;
    expect(check(makeOffer({}, { availability: { state: "unknown", checkedAt: NOW }, revision: 2 }))).toBe(true);
    expect(check(makeOffer({ amount: usd(1001) }))).toBe(false);
    expect(check(makeOffer({ tax: { treatment: "excluded", ratePercent: 1 } }))).toBe(false);
    expect(check(makeOffer({ fees: [{ kind: "a", label: "A", paidBy: "buyer" }] }))).toBe(false);
    expect(check(makeOffer({}, { id: "offer_other" }))).toBe(false);
  });

  it("needs a domain record for the same site", () => {
    const offer = makeOffer();
    expect(() =>
      createOfferApproval({ offer, siteUrl: "https://other.example/", owner: "Ada", domainVerification: DOMAIN_RECORD, now: NOW }),
    ).toThrow(/other\.example/);
  });

  it("reads offer-approvals.json strictly", () => {
    const entry = { offerId: "offer_day_pass", approval: approve(makeOffer()) };
    expect(parseOfferApprovals([entry])).toEqual([entry]);
    expect(() => parseOfferApprovals([{ offerId: "x", approval: {} }])).toThrow(/offer-approvals\.json/);
    expect(() => parseOfferApprovals({})).toThrow(/offer-approvals\.json/);
    expect(() => parseOfferApprovals([{ ...entry, offerId: "offer_other" }])).toThrow(/offer_other/);
  });
});
