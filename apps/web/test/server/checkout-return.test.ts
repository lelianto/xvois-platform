import { describe, expect, it, vi } from "vitest";
import { checkoutStatusSellers, createCheckoutStatus, returnSeller } from "../../lib/server/checkout-status.js";

const token = "a".repeat(43);
const seller = "mail.example";
const url = "https://mail.example/status";
const request = (data: object) =>
  new Request("https://xvois.com/api/checkout/return", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: "session=private" },
    body: JSON.stringify(data),
  });

function setup() {
  const answer = (status: number, body: unknown = {}) => ({
    url,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    text: async () => JSON.stringify(body),
  });
  const fetchImpl = vi.fn(async (_address: string, _init?: unknown) => answer(200));
  const status = createCheckoutStatus({ [seller]: url }, { fetchImpl, resolver: async () => ["93.184.215.14"] });
  return { answer, fetchImpl, status };
}

describe("the seller of a return link", () => {
  const one = { [seller]: url };
  const two = { ...one, "shop.example": "https://shop.example/status" };

  it("is the named seller, when that seller shares its status", () => {
    expect(returnSeller("shop.example", two)).toBe("shop.example");
    expect(returnSeller("absent.example", one)).toBeUndefined();
    expect(returnSeller("toString", one)).toBeUndefined();
    expect(returnSeller([seller, seller], one)).toBeUndefined();
  });

  it("is the only seller when the link names none, and never a guess between sellers", () => {
    expect(returnSeller(undefined, one)).toBe(seller);
    expect(returnSeller(undefined, two)).toBeUndefined();
    expect(returnSeller(undefined, {})).toBeUndefined();
  });
});

describe("checkout status of a seller", () => {
  it("sends only the status code to the seller and returns only the checkout state", async () => {
    const { answer, fetchImpl, status } = setup();
    fetchImpl.mockResolvedValueOnce(answer(200, { status: "paid", offerId: "starter", currency: "USD", session: "private" }));
    const response = await status(request({ token, seller }));
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ seller, status: "paid", offerId: "starter", currency: "USD" });
    expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(
      url,
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ token }),
        headers: { "content-type": "application/json" },
      }),
    );
  });

  it("rejects invalid codes, a missing seller and other destinations before reaching any seller", async () => {
    const { fetchImpl, status } = setup();
    expect((await status(request({ token: "bad", seller }))).status).toBe(400);
    expect((await status(request({ token }))).status).toBe(400);
    expect((await status(request({ token, seller, endpoint: "https://example.com" }))).status).toBe(400);
    expect((await status(request({ token: "a".repeat(1000), seller }))).status).toBe(413);
    expect((await status(request({ token, seller: "absent.example" }))).status).toBe(404);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("keeps missing codes separate from failures of the seller or unrecognized states", async () => {
    const { answer, fetchImpl, status } = setup();
    fetchImpl.mockResolvedValueOnce(answer(404));
    expect((await status(request({ token, seller }))).status).toBe(404);
    fetchImpl.mockResolvedValueOnce(answer(200, { status: "completed" }));
    expect((await status(request({ token, seller }))).status).toBe(502);
    fetchImpl.mockRejectedValueOnce(new Error("transport error"));
    expect((await status(request({ token, seller }))).status).toBe(502);
  });

  it("knows only sellers from the settings, each with an address on its own domain", () => {
    expect(checkoutStatusSellers()).toEqual({});
    expect(checkoutStatusSellers(JSON.stringify({ [seller]: url, "other.example": url }))).toEqual({ [seller]: url });
  });
});
