// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DealView } from "@/components/deals/deal-view";
import { PriceRequest } from "@/components/deals/price-request";
import { SiteDeals, useDeals } from "@/components/sites/site-deals";
import { buyerDeal, dealOffer, estimate, ownerDeal, ownerDeals, price } from "./deals-fixture";
import { DOMAIN, fakeApi, refusal } from "./sites-fixture";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: vi.fn() }) }));

const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => push.mockReset());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("asking for a price", () => {
  const start = () => render(<PriceRequest domain={DOMAIN} seller="Harbor Hotel" offers={[dealOffer()]} />);

  it("shows the price before it asks who the buyer is", async () => {
    const api = fakeApi({ "POST /api/deals/price": estimate(), "POST /api/deals": { token: "t.s", deal: buyerDeal() } });
    start();
    expect(screen.queryByLabelText(/Email or phone/)).toBeNull();
    type(/Quantity/, "40");
    press("See the price");
    expect(await screen.findByText("USD 4,000.00")).toBeTruthy();
    expect(api.sent("POST /api/deals/price")).toEqual([
      { domain: DOMAIN, offerId: "team", terms: { quantity: 40, payment: "monthly" } },
    ]);
    type(/Email or phone/, "buyer@team.example");
    press("Send the request");
    await waitFor(() => expect(push).toHaveBeenCalledWith("/deals/t.s"));
    expect(api.sent("POST /api/deals")).toEqual([
      { domain: DOMAIN, offerId: "team", terms: { quantity: 40, payment: "monthly" }, contact: "buyer@team.example" },
    ]);
  });

  it("offers a lower price only together with what it takes", async () => {
    const api = fakeApi({ "POST /api/deals/price": [estimate(), estimate({ price: price(40, "yearly", 1_000), better: [] })] });
    start();
    type(/Quantity/, "40");
    press("See the price");
    fireEvent.click(await screen.findByRole("button", { name: /Pay a year in advance.*USD 90\.00 per user/ }));
    expect(await screen.findByText("USD 43,200.00")).toBeTruthy();
    expect(api.sent("POST /api/deals/price")[1]).toMatchObject({ terms: { quantity: 40, payment: "yearly" } });
    expect(screen.getByText(/10% off/)).toBeTruthy();
  });

  it("does not keep a price next to other terms", async () => {
    fakeApi({ "POST /api/deals/price": estimate() });
    start();
    type(/Quantity/, "40");
    press("See the price");
    await screen.findByText("USD 4,000.00");
    type(/Quantity/, "41");
    expect(screen.queryByText("USD 4,000.00")).toBeNull();
    expect(screen.queryByLabelText(/Email or phone/)).toBeNull();
  });

  it("says that a person answers when the rules do not", async () => {
    fakeApi({ "POST /api/deals/price": estimate({ price: undefined, better: [] }) });
    start();
    type(/Quantity/, "900");
    press("See the price");
    expect(await screen.findByText(/Harbor Hotel has to price this/)).toBeTruthy();
    expect(screen.getByLabelText(/Email or phone/)).toBeTruthy();
  });

  it("explains a wrong quantity, a missing contact and a refusal", async () => {
    const api = fakeApi({ "POST /api/deals/price": estimate(), "POST /api/deals": refusal(429, "RATE_LIMITED", "You sent many requests.") });
    start();
    type(/Quantity/, "2.5");
    press("See the price");
    expect(screen.getByRole("alert").textContent).toMatch(/whole number/);
    expect(api.calls).toEqual([]);
    type(/Quantity/, "40");
    press("See the price");
    await screen.findByText("USD 4,000.00");
    press("Send the request");
    expect(screen.getByRole("alert").textContent).toMatch(/email address or a phone number/);
    type(/Email or phone/, "buyer@team.example");
    press("Send the request");
    expect(await screen.findByText("You sent many requests.")).toBeTruthy();
    expect(push).not.toHaveBeenCalled();
  });
});

describe("the page of a deal", () => {
  const GET = "GET /api/deals/t.s";
  const POST = "POST /api/deals/t.s";

  it("agrees to exactly the total on the page, and says that nothing is ordered", async () => {
    const api = fakeApi({ [GET]: { deal: buyerDeal() }, [POST]: { deal: buyerDeal({ status: "accepted", better: [], asksLeft: 0 }) } });
    render(<DealView token="t.s" />);
    fireEvent.click(await screen.findByRole("button", { name: "Agree to this price" }));
    expect(await screen.findByText(/You agreed to this price/)).toBeTruthy();
    expect(screen.getByText(/Nothing is ordered or paid/)).toBeTruthy();
    expect(api.sent(POST)).toEqual([{ do: "accept", total: 400_000 }]);
    expect(screen.queryByRole("button", { name: "Agree to this price" })).toBeNull();
  });

  it("leads to the payment page of the seller once there is one, with the total to compare", async () => {
    const agreed = { status: "accepted" as const, better: [], asksLeft: 0 };
    fakeApi({ [GET]: { deal: buyerDeal({ ...agreed, payLink: "https://pay.example/link/abc" }) } });
    render(<DealView token="t.s" />);
    const link = await screen.findByRole("link", { name: /Continue at pay\.example/ });
    expect(link.getAttribute("href")).toBe("https://pay.example/link/abc");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(screen.getByText(/Pay only if it asks for USD 4,000\.00/)).toBeTruthy();
  });

  it("shows no way to pay for an address that an owner could not save", async () => {
    fakeApi({ [GET]: { deal: buyerDeal({ status: "accepted", better: [], payLink: "javascript:alert(1)" }) } });
    render(<DealView token="t.s" />);
    expect(await screen.findByText(/You agreed to this price/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Continue at/ })).toBeNull();
  });

  it("asks the seller for another price, and keeps the old one open", async () => {
    const asked = buyerDeal({ status: "asked", target: { amount: 8_000, currency: "USD" }, asksLeft: 2 });
    const api = fakeApi({ [GET]: { deal: buyerDeal() }, [POST]: { deal: asked } });
    render(<DealView token="t.s" />);
    type(await screen.findByText(/Your price for one user/).then((label) => label.textContent ?? ""), "80");
    press("Ask the seller");
    expect(await screen.findByText(/You asked for USD 80\.00 per user/)).toBeTruthy();
    expect(api.sent(POST)).toEqual([{ do: "ask", target: 8_000 }]);
    expect(screen.getByRole("button", { name: "Agree to this price" })).toBeTruthy();
  });

  it("shows no price to agree to before the seller gave one", async () => {
    fakeApi({ [GET]: { deal: buyerDeal({ status: "asked", decidedBy: "nobody", price: price(900, "monthly"), better: [] }) } });
    render(<DealView token="t.s" />);
    expect(await screen.findByText(/Harbor Hotel has not answered yet/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Agree to this price" })).toBeNull();
  });

  it("does not let an ended price be agreed to, and gives a new one for the same terms", async () => {
    const api = fakeApi({ [GET]: { deal: buyerDeal({ ended: "expired", better: [] }) }, [POST]: { deal: buyerDeal() } });
    render(<DealView token="t.s" />);
    expect(await screen.findByText(/This price ended/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Agree to this price" })).toBeNull();
    press("Get a new price");
    expect(await screen.findByRole("button", { name: "Agree to this price" })).toBeTruthy();
    expect(api.sent(POST)).toEqual([{ do: "terms", terms: { quantity: 40, payment: "monthly" } }]);
  });

  it("loads the price again when it is not the one on the page", async () => {
    fakeApi({ [GET]: [{ deal: buyerDeal() }, { deal: buyerDeal({ price: price(40, "monthly", 500) }) }], [POST]: refusal(409, "CONFLICT", "The price is not the one you saw.") });
    render(<DealView token="t.s" />);
    fireEvent.click(await screen.findByRole("button", { name: "Agree to this price" }));
    expect(await screen.findByText("The price is not the one you saw.")).toBeTruthy();
    expect(await screen.findByText("USD 3,800.00")).toBeTruthy();
  });

  it("says when the address is wrong", async () => {
    fakeApi({ [GET]: refusal(404, "NOT_FOUND", "There is no deal at this address.") });
    render(<DealView token="t.s" />);
    expect(await screen.findByText("There is no deal at this address.")).toBeTruthy();
  });
});

describe("the deals of an owner", () => {
  const LIST = `GET /api/sites/${DOMAIN}/deals`;
  const RULES = `/api/sites/${DOMAIN}/deal-rules`;
  function Loaded() {
    const loaded = useDeals(DOMAIN, true);
    return <SiteDeals domain={DOMAIN} loaded={loaded} live />;
  }

  it("shows what waits first, with the result of a decision before it is sent", async () => {
    const waiting = ownerDeal({ status: "asked", target: { amount: 8_000, currency: "USD" } });
    const api = fakeApi({ [LIST]: [ownerDeals({ deals: [waiting] }), ownerDeals({ deals: [ownerDeal()] })], [`POST /api/sites/${DOMAIN}/deals/d1`]: { deal: ownerDeal() } });
    render(<Loaded />);
    const section = (await screen.findByRole("heading", { name: "Waiting for you" })).closest("section");
    expect(within(section!).getByText(/buyer@team\.example/)).toBeTruthy();
    expect(within(section!).getByText(/We start in March/)).toBeTruthy();
    expect(within(section!).getByText(/asks for USD 80\.00 per user/)).toBeTruthy();
    type(/Discount in percent/, "18");
    expect(screen.getByText(/USD 82\.00 per user/)).toBeTruthy();
    press("Offer this price");
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Waiting for you" })).toBeNull());
    expect(api.sent(`POST /api/sites/${DOMAIN}/deals/d1`)).toEqual([
      { step: { do: "offer", discountBps: 1_800 }, seen: "2026-12-27T08:00:00.000Z" },
    ]);
  });

  it("shows the new terms when the buyer was faster than the owner", async () => {
    const waiting = ownerDeal({ status: "asked" });
    const changed = ownerDeal({ status: "asked", price: price(7, "monthly"), updatedAt: "2026-12-27T09:00:00.000Z" });
    fakeApi({
      [LIST]: [ownerDeals({ deals: [waiting] }), ownerDeals({ deals: [changed] })],
      [`POST /api/sites/${DOMAIN}/deals/d1`]: refusal(409, "CONFLICT", "The buyer changed this deal. Look at it again."),
    });
    render(<Loaded />);
    fireEvent.change(await screen.findByLabelText(/Discount in percent/), { target: { value: "18" } });
    press("Offer this price");
    expect(await screen.findByText(/^7 × user/)).toBeTruthy();
    expect(screen.getByText(/The buyer changed this deal/)).toBeTruthy();
  });

  it("says that an earlier price ran out, and offers to keep only one that can stay", async () => {
    const asked = { status: "asked" as const, target: { amount: 8_000, currency: "USD" } };
    fakeApi({ [LIST]: ownerDeals({ deals: [ownerDeal({ ...asked, ended: "expired" })] }) });
    const { unmount } = render(<Loaded />);
    expect(await screen.findByText(/ran out while the buyer waited/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keep my price" })).toBeTruthy();
    unmount();
    fakeApi({ [LIST]: ownerDeals({ deals: [ownerDeal({ ...asked, ended: "changed" })] }) });
    render(<Loaded />);
    expect(await screen.findByText(/you cannot keep it/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Keep my price" })).toBeNull();
  });

  it("records a win only for a price that the buyer agreed to", async () => {
    const deals = [ownerDeal({ id: "d1", status: "accepted" }), ownerDeal({ id: "d2" })];
    const api = fakeApi({ [LIST]: ownerDeals({ deals }), [`POST /api/sites/${DOMAIN}/deals/d1`]: { deal: deals[0]! } });
    render(<Loaded />);
    await screen.findByText("Agreed");
    expect(screen.getAllByRole("button", { name: /Mark as won/ })).toHaveLength(1);
    press(/Mark as won/);
    await waitFor(() => expect(api.sent(`POST /api/sites/${DOMAIN}/deals/d1`)).toMatchObject([{ step: { do: "won" } }]));
  });

  it("sends a payment link only for a price that the buyer agreed to", async () => {
    const path = `POST /api/sites/${DOMAIN}/deals/d1`;
    const agreed = ownerDeal({ status: "accepted" });
    const sent = ownerDeal({ status: "accepted", payLink: "https://pay.example/link/abc" });
    const api = fakeApi({
      [LIST]: [ownerDeals({ deals: [agreed, ownerDeal({ id: "d2" })] }), ownerDeals({ deals: [sent] })],
      [path]: { deal: sent },
    });
    render(<Loaded />);
    expect(await screen.findAllByLabelText("Payment link for this deal")).toHaveLength(1);
    expect(screen.getByText(/for exactly USD 4,000\.00/)).toBeTruthy();
    expect(screen.getByText(/XVOIS does not write to the buyer/)).toBeTruthy();
    press("Show the link to the buyer");
    expect(await screen.findByText(/Paste the address/)).toBeTruthy();
    expect(api.sent(path)).toEqual([]);
    type("Payment link for this deal", " https://pay.example/link/abc ");
    press("Show the link to the buyer");
    await waitFor(() => expect(api.sent(path)).toMatchObject([{ step: { do: "payLink", url: "https://pay.example/link/abc" } }]));
    expect(await screen.findByText(/The buyer sees this link: https:\/\/pay\.example\/link\/abc/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Replace the link" })).toBeTruthy();
  });

  it("saves a rule, and shows the lowest price that it allows first", async () => {
    const api = fakeApi({ [LIST]: ownerDeals(), [`PUT ${RULES}`]: { saved: true } });
    render(<Loaded />);
    fireEvent.click(await screen.findByRole("button", { name: /Set the rules for Team plan/ }));
    type(/What is one/, "user");
    type(/Largest quantity/, "500");
    press("Add a quantity discount");
    type(/From quantity/, "50");
    type(/Quantity discount in percent/, "5");
    type(/Discount for a year in advance/, "10");
    type(/Most that you give/, "15");
    expect(screen.getByText(/lowest price .*USD 85\.00 per user/)).toBeTruthy();
    press("Save the rules");
    await waitFor(() => expect(api.sent(`PUT ${RULES}`)).toHaveLength(1));
    expect(api.sent(`PUT ${RULES}`)[0]).toEqual({
      offerId: "team",
      unit: "user",
      maxQuantity: 500,
      volume: [{ from: 50, discountBps: 500 }],
      yearlyBps: 1_000,
      maxDiscountBps: 1_500,
    });
  });

  it("says that a rule stopped because the price changed", async () => {
    const rule = { offerId: "team", unit: "user", volume: [], maxDiscountBps: 1_000, maxQuantity: 10 };
    fakeApi({ [LIST]: ownerDeals({ rules: [rule], stopped: ["team"] }) });
    render(<Loaded />);
    expect(await screen.findByText(/The price changed, so these rules stopped/)).toBeTruthy();
  });

  it("does not look empty when the deals could not be loaded", async () => {
    fakeApi({ [LIST]: refusal(500, "ACTION_FAILED", "Something went wrong.") });
    render(<Loaded />);
    expect(await screen.findByText(/could not be loaded/)).toBeTruthy();
    expect(screen.queryByText(/No requests yet/)).toBeNull();
  });
});
