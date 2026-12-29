import { describe, expect, it, vi } from "vitest";
import { exampleSeller } from "../../lib/server/example-seller.js";
import type { Seller } from "../../lib/server/sellers.js";

const seller = (domain: string, change: Partial<Seller> = {}, priceType = "fixed") =>
  ({
    domain,
    name: domain,
    key: { privateKey: "", keyId: "k" },
    approved: () => ({ offers: [{ id: "a", price: { priceType, amount: { amount: 900, currency: "USD" } } }], pages: [], facts: [] }),
    ...change,
  }) as unknown as Seller;
const directory = (...live: Seller[]) => ({ live: async () => live });

describe("the shop that visitors try", () => {
  it("is the first live shop where a buyer can do every step", async () => {
    expect(await exampleSeller(directory(seller("a.example"), seller("b.example")))).toEqual({ domain: "a.example", name: "a.example" });
  });

  it.each([
    ["may not sign quotes now", { quotesPaused: true as const }, "fixed"],
    ["has no key", { key: undefined }, "fixed"],
    ["has no fixed price", {}, "from"],
  ])("is another live shop when the first one %s", async (_name, change, priceType) => {
    expect(await exampleSeller(directory(seller("a.example", change, priceType), seller("b.example")))).toMatchObject({
      domain: "b.example",
    });
  });

  it("is nothing when the store fails or is slow, so the home page still opens", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = { live: () => Promise.reject(new Error("no store")) };
    expect(await exampleSeller(broken)).toBeUndefined();
    const slow = { live: () => new Promise<Seller[]>(() => {}) };
    expect(await exampleSeller(slow, 5)).toBeUndefined();
    vi.restoreAllMocks();
  });
});
