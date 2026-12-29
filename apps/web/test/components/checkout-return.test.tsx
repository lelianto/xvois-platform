// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CheckoutReturn } from "@/components/checkout-return";

const token = "a".repeat(43);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the page a buyer returns to after a checkout", () => {
  it("asks about the named seller, shows what it confirmed and takes the code out of the address", async () => {
    const send = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ seller: "mail.example", status: "paid", offerId: "starter", currency: "EUR" }),
    );
    vi.stubGlobal("fetch", send);
    window.history.replaceState(null, "", `/checkout/return?seller=mail.example#token=${token}`);
    render(<CheckoutReturn seller="mail.example" />);
    expect(await screen.findByText("mail.example confirmed your payment.")).toBeTruthy();
    expect(screen.getByText("Offer starter · EUR")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Continue with the seller agent" }).getAttribute("href")).toBe("/agents/mail.example");
    expect(JSON.parse(String(send.mock.calls[0]?.[1].body))).toEqual({ token, seller: "mail.example" });
    expect(window.location.hash).toBe("");
  });

  it("sends the code nowhere without a seller", async () => {
    const send = vi.fn();
    vi.stubGlobal("fetch", send);
    window.history.replaceState(null, "", `/checkout/return#token=${token}`);
    render(<CheckoutReturn />);
    expect(await screen.findByText("Checkout status is unavailable for this seller.")).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
    expect(window.location.hash).toBe("");
  });
});
