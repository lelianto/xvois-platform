import { describe, expect, it } from "vitest";
import { createSellerAvailability } from "../../lib/server/seller-availability";

describe("seller availability source", () => {
  it("sends only commerce fields to the configured seller and reads its response", async () => {
    const lookup = createSellerAvailability('{"shop.example":"https://shop.example/availability"}', {
      resolver: async () => ["93.184.216.34"],
      fetchImpl: async (input) => {
        const url = new URL(input);
        expect(url.origin + url.pathname).toBe("https://shop.example/availability");
        expect(Object.fromEntries(url.searchParams)).toEqual({ offerId: "offer_1", checkIn: "2027-01-01", quantity: "2" });
        return {
          url: input,
          status: 200,
          headers: new Headers({ "content-type": "application/json" }),
          text: async () => JSON.stringify({ state: "in_stock", unitPrice: { amount: 100, currency: "USD" } }),
        };
      },
    });
    expect(await lookup("shop.example", "offer_1", { checkIn: "2027-01-01", quantity: 2, email: "test@example.org" })).toMatchObject({
      state: "in_stock",
      unitPrice: { amount: 100, currency: "USD" },
    });
    expect(await lookup("other.example", "offer_1", {})).toBeUndefined();
  });

  it("returns no live observation on an upstream failure", async () => {
    const lookup = createSellerAvailability('{"shop.example":"https://shop.example/availability"}', {
      resolver: async () => ["93.184.216.34"],
      fetchImpl: async (url) => ({ url, status: 503, headers: new Headers(), text: async () => "" }),
    });
    expect(await lookup("shop.example", "offer_1", {})).toBeUndefined();
  });
});
