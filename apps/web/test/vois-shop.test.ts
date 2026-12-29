import { expect, it } from "vitest";
import { understandVois, voisLanguage } from "../lib/vois-shop";

it("keeps the product search separate from quantity, destination and rupiah limit", () => {
  const text = "Hi voice, carikan kopi arabika 5 kilogram, budget 1 juta, kirim ke Tangerang";
  expect(voisLanguage(text, "en")).toBe("id");
  expect(understandVois(text, "id")).toEqual({
    product: "kopi arabika",
    pieces: null,
    grams: 5000,
    budget: { currency: "IDR", amount: 1000000, billingUnit: "once" },
    city: "Tangerang",
    deadline: null,
  });
});

it("preserves explicitly requested currency and a delivery deadline in English", () => {
  const text = "Find 5 kilograms of Arabica coffee under EUR 110, delivered to Tangerang before 2027-01-04";
  expect(understandVois(text, "en")).toMatchObject({
    grams: 5000,
    city: "Tangerang",
    deadline: "2027-01-04",
    budget: { currency: "EUR", amount: 11000, billingUnit: "once" },
  });
});
