import { readFileSync } from "node:fs";
import { offerSchema } from "@xvois/compiler";
import { createEd25519QuoteSigner, priceOffer, signQuote } from "@xvois/trust";
import { describe, expect, it } from "vitest";
import { compareQuoteContract } from "../../lib/server/quote-contract";
import { createTestKey } from "../seller-fixture";

const key = createTestKey();
const now = "2026-12-28T10:00:00Z";
const fixtures: Array<{ id: string }> = JSON.parse(
  readFileSync(new URL("../../../../fixtures/sellers/acmemail.example/offers.json", import.meta.url), "utf8"),
);
const offer = offerSchema.parse({
  ...fixtures.find(({ id }) => id === "offer_start"),
  observedAt: now,
  validUntil: "2026-12-30T10:00:00Z",
});
const signer = createEd25519QuoteSigner(key.privateKey, "release-test");
const quote = (amount: number, at = now) =>
  signQuote(
    priceOffer({
      offer: { ...offer, price: { ...offer.price, amount: { amount, currency: "IDR" } } },
      siteUrl: "https://acmemail.example/",
      now: at,
      request: { quantity: 1 },
    }),
    signer,
  );

describe("the quote release contract", () => {
  it("ignores identifiers and issuance time, and detects a validly signed total change", async () => {
    const baseline = await quote(99_000);
    const same = await quote(99_000, "2026-12-28T10:01:00Z");
    const changed = await quote(100_000);
    const compare = (candidate: unknown) =>
      compareQuoteContract({ quote: baseline, publicKey: key.publicKey }, { quote: candidate, publicKey: key.publicKey });
    expect(compare(same)).toEqual({ status: "match", differences: [] });
    expect(compare(changed)).toMatchObject({ status: "changed", differences: expect.arrayContaining(["totals", "lineItems"]) });
    expect(compare({ ...changed, totals: baseline.totals })).toMatchObject({ status: "unverified" });
  });
});
