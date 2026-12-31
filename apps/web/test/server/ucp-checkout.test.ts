import { describe, expect, it } from "vitest";
import { checkoutLineItem, checkoutPartners, readSellerCheckout, toUcpAmount } from "../../lib/server/ucp-checkout";
import { UCP_VERSION } from "../../lib/ucp-checkout";

const session = "29f807ef-29cb-4bd5-9d75-a46be40efd61";
const check = {
  ucp: { version: UCP_VERSION },
  id: session,
  currency: "IDR",
  totals: [{ type: "total", amount: 9_900_000 }],
  status: "requires_escalation",
  continue_url: `https://mail.example/checkout/${session}`,
};

describe("seller checkout trust boundary", () => {
  it("converts XVOIS whole rupiah quotes to ISO minor units for UCP", () => {
    expect(toUcpAmount(99_000, "IDR")).toBe(9_900_000);
    expect(toUcpAmount(1_200, "USD")).toBe(1_200);
    expect(toUcpAmount(Number.MAX_SAFE_INTEGER, "IDR")).toBeUndefined();
  });
  it("only configures a partner on its declared HTTPS origin", () => {
    expect(
      checkoutPartners(
        JSON.stringify({
          "mail.example": { endpoint: "https://mail.example/api/ucp", key: "x".repeat(32), offer: "credit-top-up" },
          "other.example": { endpoint: "https://mail.example/api/ucp", key: "x".repeat(32), offer: "credit-top-up" },
        }),
      ),
    ).toHaveProperty(["mail.example", "offer"], "credit-top-up");
    expect(
      Object.keys(
        checkoutPartners(
          JSON.stringify({
            "other.example": { endpoint: "https://mail.example/api/ucp", key: "x".repeat(32), offer: "credit-top-up" },
          }),
        ),
      ),
    ).toEqual([]);
  });

  it("keeps a valid partner available when an unrelated entry is malformed", () => {
    const partner = { endpoint: "https://merchant.example/ucp", key: "x".repeat(32), offer: "monthly" };
    expect(checkoutPartners(JSON.stringify({ "merchant.example": partner, "invalid.example": { endpoint: "bad" } }))).toEqual({
      "merchant.example": partner,
    });
    expect(checkoutLineItem(partner, { currency: "USD", amount: 3800, minorAmount: 3800, quantity: 2 })).toEqual({
      item: { id: "monthly" },
      quantity: 2,
    });
  });

  it("rejects a changed total, currency, session, or external checkout URL", () => {
    const expected = { seller: "mail.example", id: session, currency: "IDR", amount: 9_900_000 };
    expect(readSellerCheckout(check, expected)).toMatchObject({ status: "review", amount: 9_900_000, href: check.continue_url });
    expect(readSellerCheckout({ ...check, totals: [{ type: "total", amount: 10_000_000 }] }, expected)).toBeUndefined();
    expect(readSellerCheckout({ ...check, currency: "USD" }, expected)).toBeUndefined();
    expect(readSellerCheckout({ ...check, id: "266bb0ca-e74d-46bd-ab11-25d5227b0432" }, expected)).toBeUndefined();
    expect(readSellerCheckout({ ...check, continue_url: "https://example.org/pay" }, expected)).toBeUndefined();
  });

  it("only treats completion with an order reference as confirmed", () => {
    const expected = { seller: "mail.example", id: session, currency: "IDR", amount: 9_900_000 };
    expect(readSellerCheckout({ ...check, status: "complete_in_progress" }, expected)?.status).toBe("pending");
    expect(readSellerCheckout({ ...check, status: "completed" }, expected)).toBeUndefined();
    expect(readSellerCheckout({ ...check, status: "completed", order: { id: "order-1" } }, expected)).toMatchObject({
      status: "confirmed",
      order: "order-1",
    });
  });

  it("matches the seller checkout total and distinguishes it from a changed tax-inclusive total", () => {
    const expected = { seller: "queue.example", id: session, currency: "USD", amount: 1900 };
    const completed = {
      ucp: { version: UCP_VERSION },
      id: session,
      currency: "USD",
      status: "completed",
      order: { id: "taxed-order" },
    };
    expect(readSellerCheckout({ ...completed, totals: [{ type: "total", amount: 1900 }] }, expected)).toMatchObject({
      status: "confirmed",
      amount: 1900,
      order: completed.order.id,
    });
    const withTax = {
      ...completed,
      totals: [
        { type: "tax", amount: 152 },
        { type: "total", amount: 2052 },
      ],
    };
    expect(readSellerCheckout(withTax, expected)).toBeUndefined();
    expect(readSellerCheckout(withTax, { ...expected, amount: 2052 })).toMatchObject({ status: "confirmed", amount: 2052 });
  });
});
