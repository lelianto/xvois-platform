// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import SellerQuotePage from "@/app/agents/[domain]/quote/page";
import QuoteDeskPage from "@/app/quote-desk/page";

const mocks = vi.hoisted(() => ({ find: vi.fn(), live: vi.fn(), offers: vi.fn() }));
vi.mock("@/lib/server/sellers", () => ({ getSellers: () => mocks, isLive: (seller: { live: boolean }) => seller.live }));
vi.mock("@/lib/server/commerce", () => ({ getCommerce: () => ({ listOffers: mocks.offers }) }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("404");
  },
  redirect: (path: string) => {
    throw new Error(`to ${path}`);
  },
}));

const offer = {
  id: "sea",
  title: "Sea room",
  price: { priceType: "fixed", amount: { amount: 8_000, currency: "USD" }, billingUnit: "per_night" },
  source: { url: "javascript:alert(1)" },
};
const seller = (domain: string, change: object = {}) => ({
  domain,
  name: `Shop ${domain}`,
  live: true,
  approved: () => ({ offers: [offer], pages: [] }),
  ...change,
});
const open = (domain: string) => SellerQuotePage({ params: Promise.resolve({ domain }) });

beforeEach(() => {
  mocks.find.mockReset().mockResolvedValue(seller("a.example"));
  mocks.live.mockReset();
  mocks.offers.mockReset().mockResolvedValue([offer]);
});
afterEach(cleanup);

it("opens the only seller, and lets the visitor choose between more", async () => {
  mocks.live.mockResolvedValue([seller("a.example")]);
  await expect(QuoteDeskPage()).rejects.toThrow("to /agents/a.example/quote");
  mocks.live.mockResolvedValue([seller("a.example"), seller("b.example")]);
  render(await QuoteDeskPage());
  expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
    "/agents/a.example",
    "/agents/a.example/quote",
    "/agents/b.example",
    "/agents/b.example/quote",
  ]);
  expect(screen.getByRole("link", { name: "See the prices: Shop b.example" }).getAttribute("href")).toBe("/agents/b.example/quote");
  cleanup();
  mocks.live.mockResolvedValue([]);
  render(await QuoteDeskPage());
  expect(screen.getByText(/No seller has a current price/)).toBeTruthy();
});

it("offers no quote while the seller cannot sign one", async () => {
  render(await open("a.example"));
  expect(screen.getAllByText("USD 80.00").length).toBeGreaterThan(0);
  expect(screen.getByTestId("no-quotes").textContent).toContain("cannot sign quotes right now");
  expect(screen.queryByTestId("get-quote")).toBeNull();
});

it("shows where to buy the chosen offer, also when no quote can be signed", async () => {
  const approved = () => ({ offers: [offer], pages: [], buyLinks: { general: "https://pay.example/", offers: { sea: "https://pay.example/sea" } } });
  mocks.find.mockResolvedValue(seller("a.example", { approved }));
  render(await open("a.example"));
  expect(screen.getByTestId("buy").getAttribute("href")).toBe("https://pay.example/sea");
  cleanup();
  mocks.find.mockResolvedValue(seller("a.example"));
  render(await open("a.example"));
  expect(screen.queryByTestId("buy")).toBeNull();
});

it("offers a seller-site handoff and labels unknown tax before a quote", async () => {
  mocks.find.mockResolvedValue(seller("a.example", { siteUrl: "https://a.example/" }));
  render(await open("a.example"));
  expect(screen.getByRole("link", { name: "Visit Shop a.example" }).getAttribute("href")).toBe("https://a.example/");
  expect(screen.getByText(/Tax inclusion is unknown/)).toBeTruthy();
});

it("moves to the host that publishes the key, and knows no page for a seller that is not live", async () => {
  mocks.find.mockResolvedValue(seller("www.a.example"));
  await expect(open("a.example")).rejects.toThrow("to /agents/www.a.example/quote");
  mocks.find.mockResolvedValue(seller("a.example", { live: false }));
  await expect(open("a.example")).rejects.toThrow("404");
  mocks.find.mockResolvedValue(undefined);
  await expect(open("a.example")).rejects.toThrow("404");
  await expect(open("%E0%A4%A")).rejects.toThrow("404");
});
