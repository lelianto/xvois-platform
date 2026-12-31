// @vitest-environment jsdom
import { readFile } from "node:fs/promises";
import type { Offer } from "@xvois/compiler";
import { createEd25519QuoteSigner, issueQuote, type Quote } from "@xvois/trust";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { offersToAsk, SignedPrices } from "@/components/signed-prices";
import type { FoundAgent, SearchBudget } from "@/lib/seller-search";
import { forgetKeys } from "@/lib/signed-price";
import { createTestKey, TEST_KEY_ID } from "../seller-fixture";
import { type Call, fakeApi } from "./fake-api";

const key = createTestKey();
const QUOTES = "POST /api/quotes";
const KEY = "GET /api/quotes/key";
const quotes: Record<string, Quote> = {};
const agents: FoundAgent[] = [
  {
    domain: "acmemail.example",
    name: "AcmeMail",
    offers: [
      { title: "Grow", price: "IDR 349,000", quoteOfferId: "offer_grow" },
      { title: "Start", price: "IDR 99,000", quoteOfferId: "offer_start" },
    ],
  },
];
const limit = (amount: number): SearchBudget => ({ amount, currency: "IDR", billingUnit: "once" });
const signed = (call: Call) => ({ quote: quotes[(call.body as { offerId: string }).offerId] });
const published = { keyId: TEST_KEY_ID, from: "seller", publicKey: key.publicKey };
const row = (title: string) => within(screen.getAllByText(title)[0]?.closest("li") as HTMLElement);

beforeAll(async () => {
  const offers = JSON.parse(await readFile("fixtures/sellers/acmemail.example/offers.json", "utf8")) as Offer[];
  for (const id of ["offer_start", "offer_grow"]) {
    const offer = { ...(offers.find((item) => item.id === id) as Offer), validUntil: new Date(Date.now() + 86_400_000).toISOString() };
    const input = { offer, request: {}, siteUrl: "https://acmemail.example/", now: new Date().toISOString() };
    quotes[id] = await issueQuote(input, createEd25519QuoteSigner(key.privateKey, TEST_KEY_ID));
  }
});
afterEach(() => {
  cleanup();
  forgetKeys();
  vi.unstubAllGlobals();
});

it("asks every offer, checks the signatures here and leads to the cheapest one that fits", async () => {
  const api = fakeApi({ [QUOTES]: signed, [KEY]: published });
  render(<SignedPrices agents={agents} budget={limit(400_000)} />);
  expect(await screen.findByText("Lowest verified estimate")).toBeTruthy();
  expect(row("Start").getByText("Lowest verified estimate")).toBeTruthy();
  expect(row("Grow").getByText("Estimate within limit")).toBeTruthy();
  expect(row("Start").getByText("Verified")).toBeTruthy();
  expect(row("Start").getByRole("link", { name: "Continue with AcmeMail for Start" }).getAttribute("href")).toBe(
    "/agents/acmemail.example/quote?offer=offer_start",
  );
  expect(api.sent(QUOTES)).toHaveLength(2);
  expect(api.sent(KEY)).toHaveLength(1);
});

it("counts the signed total against the budget", async () => {
  fakeApi({ [QUOTES]: signed, [KEY]: published });
  render(<SignedPrices agents={agents} budget={limit(98_999)} />);
  expect(await screen.findByText(/No price that your browser could verify fits/)).toBeTruthy();
  expect(screen.getAllByText("Over budget")).toHaveLength(2);
});

it("hands off in the same thread, and only shows confirmation after reading the seller status", async () => {
  const href = "https://acmemail.example/checkout/one";
  const checkout = { id: "test-checkout", currency: "IDR", amount: quotes.offer_start.totals.total.amount };
  const api = fakeApi({
    [QUOTES]: signed,
    [KEY]: published,
    "POST /api/vois/ucp": (call) =>
      (call.body as { action: string }).action === "create"
        ? { ...checkout, status: "review", href }
        : { ...checkout, status: "confirmed", order: "seller-order" },
  });
  render(<SignedPrices agents={agents} budget={limit(400_000)}
    ucpOffers={[{ seller: "acmemail.example", offer: "offer_start" }]} />);
  expect(await screen.findByText(/Authorize a checkout for/)).toBeTruthy();
  expect(api.sent("POST /api/vois/ucp")).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Authorize checkout with AcmeMail" }));
  const handoff = await screen.findByRole("link", { name: "Continue on acmemail.example" });
  expect(handoff.getAttribute("href")).toBe(href);
  expect(handoff.getAttribute("target")).toBe("_blank");
  expect(screen.queryByText(/confirmed the order/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Check payment status" }));
  expect(await screen.findByText("AcmeMail confirmed the order.")).toBeTruthy();
  expect(api.sent("POST /api/vois/ucp")).toHaveLength(2);
  expect(api.sent("POST /api/vois/ucp")[0]).toMatchObject({ action: "create", authorize: true });
});

it("never calls a price verified when it was changed, or when the seller has no key on its website", async () => {
  const changed = structuredClone(quotes.offer_start) as Quote;
  changed.totals.total.amount -= 1_000;
  fakeApi({ [QUOTES]: (call: Call) => (JSON.stringify(call.body).includes("start") ? { quote: changed } : signed(call)), [KEY]: published });
  const { unmount } = render(<SignedPrices agents={agents} budget={limit(400_000)} />);
  expect(await screen.findByText("Lowest verified estimate")).toBeTruthy();
  expect(row("Start").getByText("Wrong signature")).toBeTruthy();
  unmount();
  forgetKeys();

  fakeApi({ [QUOTES]: signed, [KEY]: { keyId: TEST_KEY_ID, from: "seller", missing: true } });
  render(<SignedPrices agents={agents} budget={limit(400_000)} />);
  expect(await screen.findByText(/acmemail\.example has not put its key on its website/)).toBeTruthy();
  expect(screen.queryByText("Verified")).toBeNull();
  expect(screen.queryByText("Lowest verified estimate")).toBeNull();
});

it("goes on when a seller does not answer, and asks a few offers only, every seller first", async () => {
  fakeApi({ [QUOTES]: (call: Call) => (JSON.stringify(call.body).includes("grow") ? Response.json({}, { status: 500 }) : signed(call)), [KEY]: published });
  render(<SignedPrices agents={agents} budget={limit(400_000)} />);
  expect(await screen.findByText("Lowest verified estimate")).toBeTruthy();
  expect(row("Grow").getByText("No answer")).toBeTruthy();
  const many = Array.from({ length: 5 }, (_, index) => ({ ...agents[0], domain: `shop${index}.example` }) as FoundAgent);
  expect(offersToAsk(many).map(({ domain }) => domain)).toEqual([...many.map(({ domain }) => domain), "shop0.example"]);
});
