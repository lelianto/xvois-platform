import { readFile } from "node:fs/promises";
import type { Offer } from "@xvois/compiler";
import { beforeAll, describe, expect, it } from "vitest";
import { comparePrices } from "../src/price-check.js";

const DAY = 86_400_000;
let published: Offer[];
let now: number;

beforeAll(async () => {
  published = JSON.parse(await readFile("fixtures/sellers/acmemail.example/offers.json", "utf8")) as Offer[];
  now = Date.parse(published[0]?.validUntil ?? "") - 20 * DAY;
});

describe("daily price check", () => {
  it("finds nothing when only the reading time changed", () => {
    const current = published.map((offer) => ({ ...offer, observedAt: new Date(now).toISOString() }));
    expect(comparePrices({ published, current, now })).toEqual([]);
  });

  it("names a changed price, a removed offer and a new offer", () => {
    const current = structuredClone(published).filter((offer) => offer.id !== "offer_scale");
    const start = current.find((offer) => offer.id === "offer_start");
    if (!start?.price.amount) throw new Error("fixture");
    start.price.amount.amount += 1_000;
    current.push({ ...start, id: "offer_new", title: "New" });
    const problems = comparePrices({ published, current, now });
    expect(problems).toHaveLength(3);
    expect(problems).toContain("offer_start changed on the seller's site.");
    expect(problems).toContain("offer_scale is no longer on the seller's site.");
    expect(problems).toContain("offer_new is new and not published yet.");
  });

  it("names an offer whose description changed while its price stayed", () => {
    const current = published.map((offer) => (offer.id === "offer_start" ? { ...offer, description: "1,000 emails" } : offer));
    expect(comparePrices({ published, current, now })).toEqual(["The description of offer_start changed on the seller's site."]);
    const spaced = published.map((offer) => ({ ...offer, description: ` ${offer.description.replaceAll(" ", "  ")}` }));
    expect(comparePrices({ published, current: spaced, now })).toEqual([]);
  });

  it("warns five days before the published prices expire", () => {
    const problems = comparePrices({ published, current: published, now: now + 16 * DAY });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("expire");
  });
});
