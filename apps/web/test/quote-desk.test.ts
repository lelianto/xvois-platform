import { readFile } from "node:fs/promises";
import type { Offer } from "@xvois/compiler";
import { describe, expect, it } from "vitest";
import { limitExample, parseLimit, toDeskOffers } from "../lib/quote-desk.js";

const read = async (path: string) => JSON.parse(await readFile(path, "utf8")) as unknown;

describe("quote desk rows", () => {
  it("shows the seller's prices in order, with offers without a price last", async () => {
    const rows = toDeskOffers((await read("fixtures/sellers/acmemail.example/offers.json")) as Offer[]);
    expect(rows.map((row) => row.price)).toEqual(["Rp99.000", "Rp349.000", "Rp679.000", null]);
    expect(rows[0]).toMatchObject({ id: "offer_start", billing: "one-time" });
  });

  it("reads a typed limit without guessing", () => {
    const rupiah = (text: string) => parseLimit(text, "IDR");
    expect(["500000", "500.000", " Rp 1,500,000 ", ""].map(rupiah)).toEqual([500_000, 500_000, 1_500_000, null]);
    expect(["500.00", "0", "-5", "5e5", "lots", "1.5"].map(rupiah)).toEqual(Array(6).fill("invalid"));
  });

  it("reads a limit in the currency of the offer", () => {
    const dollars = (text: string) => parseLimit(text, "USD");
    expect(["19.99", "USD 1,250.5", "500", ""].map(dollars)).toEqual([1_999, 125_050, 50_000, null]);
    expect(["19,99", "1.000", "500.000", "0.00", "EUR 5", "5."].map(dollars)).toEqual(Array(6).fill("invalid"));
    expect(parseLimit("1.500", "KWD")).toBe(1_500);
    for (const currency of ["IDR", "USD", "JPY", "KWD"]) expect(parseLimit(limitExample(currency), currency)).toBeTypeOf("number");
  });
});

describe("public key files", () => {
  it("publishes the same key for xvois.com that deploys use", async () => {
    expect(await read("apps/web/public/.well-known/xvois-keys.json")).toEqual(await read("deploy/keys/xvois.com.json"));
  });

  it("keeps demo secrets and stored prices out of the page", async () => {
    for (const file of [
      "components/quote-desk.tsx",
      "lib/quote-desk.ts",
      "lib/quote-check.ts",
      "app/quote-desk/page.tsx",
      "app/agents/[domain]/quote/page.tsx",
    ]) {
      expect(await readFile(`apps/web/${file}`, "utf8")).not.toMatch(/secret|hmac-sha256"|99_?000|349_?000/i);
    }
  });
});
