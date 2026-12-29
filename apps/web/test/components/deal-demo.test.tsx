// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { DealConsent } from "@/components/deal-consent";
import { DealDemo } from "@/components/deals/deal-demo";

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const role = (name: "Buyer" | "Seller") => fireEvent.click(screen.getByRole("radio", { name }));
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= () => {};
  HTMLDialogElement.prototype.close ??= () => {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the example deal, from both sides", () => {
  it("goes from a price to a commitment, to the owner and to a signed agreement, without a request", async () => {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    render(<DealDemo start={{ quantity: 50, payment: "monthly" }} />);
    expect(screen.getByText("USD 950.00")).toBeTruthy();
    press(/Pay a year in advance/);
    expect(await screen.findByText("USD 10,200.00")).toBeTruthy();
    type(/Your price for one user/, "16.00");
    press("Ask the seller");
    press("Answer as the seller");
    expect((screen.getByRole("radio", { name: "Seller" }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText(/asks for USD 16\.00 per user a month/)).toBeTruthy();
    type(/Discount/, "18");
    press("Offer this price");
    role("Buyer");
    expect(await screen.findByText("USD 9,840.00")).toBeTruthy();
    await screen.findByText(/checked the signature/i);
    press("Agree to this price");
    expect(screen.getByText("You agreed to this price.")).toBeTruthy();
    expect(fetched).not.toHaveBeenCalled();
  });

  it("shows that a changed price fails the check, and then nobody can agree", async () => {
    render(<DealDemo start={{ quantity: 50, payment: "monthly" }} />);
    await screen.findByText(/checked the signature/i);
    press("Change the price in secret");
    await screen.findByText(/does not match this price/);
    expect(screen.queryByRole("button", { name: "Agree to this price" })).toBeNull();
    press("Put the real price back");
    await waitFor(() => expect(screen.getByRole("button", { name: "Agree to this price" })).toBeTruthy());
  });

  it("leaves a quantity above the limit to the person who sells", () => {
    render(<DealDemo start={{ quantity: 500, payment: "monthly" }} />);
    expect(screen.queryByRole("button", { name: "Agree to this price" })).toBeNull();
    press("Answer as the seller");
    type(/Discount/, "95");
    press("Offer this price");
    expect(screen.getByRole("alert").textContent).toMatch(/less than 90%/);
  });
});

describe("the question before the agent asks a seller", () => {
  const request = { seller: "shop.example", offerId: "team", quantity: 50, payment: "yearly", example: false } as const;

  it("takes the contact from the visitor, and only a real one", () => {
    const answer = vi.fn();
    render(<DealConsent request={request} onAnswer={answer} />);
    fireEvent.submit(document.querySelector("form")!);
    expect(answer).not.toHaveBeenCalled();
    type("Email or phone", "buyer@company.example");
    fireEvent.submit(document.querySelector("form")!);
    expect(answer).toHaveBeenCalledWith({ contact: "buyer@company.example" });
  });

  it("shows where the request goes and what it holds", () => {
    render(<DealConsent request={request} onAnswer={vi.fn()} />);
    const text = document.querySelector("dl")?.textContent;
    for (const value of ["shop.example", "team", "50", "yearly"]) expect(text).toContain(value);
  });

  it("sends nothing on no", () => {
    const answer = vi.fn();
    render(<DealConsent request={request} onAnswer={answer} />);
    fireEvent.click(screen.getByText("Not now"));
    expect(answer).toHaveBeenCalledWith(null);
  });
});
