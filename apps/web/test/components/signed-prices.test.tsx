// @vitest-environment jsdom
import { readFile } from "node:fs/promises";
import type { Offer } from "@xvois/compiler";
import { createEd25519QuoteSigner, issueQuote, type Quote } from "@xvois/trust";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { offersToAsk, SignedPrices } from "@/components/signed-prices";
import { VoisOrder } from "@/components/vois-order";
import type { FoundAgent, SearchBudget } from "@/lib/seller-search";
import { forgetKeys } from "@/lib/signed-price";
import type { VoisOffer } from "@/lib/vois-shop";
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
  expect(await screen.findByText("Best fit")).toBeTruthy();
  expect(row("Start").getByText("Best fit")).toBeTruthy();
  expect(row("Grow").getByText("Fits")).toBeTruthy();
  expect(screen.getByText("Verified")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Continue with AcmeMail" }).getAttribute("href")).toBe(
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

it("never calls a price verified when it was changed, or when the seller has no key on its website", async () => {
  const changed = structuredClone(quotes.offer_start) as Quote;
  changed.totals.total.amount -= 1_000;
  fakeApi({ [QUOTES]: (call: Call) => (JSON.stringify(call.body).includes("start") ? { quote: changed } : signed(call)), [KEY]: published });
  const { unmount } = render(<SignedPrices agents={agents} budget={limit(400_000)} />);
  expect(await screen.findByText("Best fit")).toBeTruthy();
  expect(row("Start").getByText("Wrong signature")).toBeTruthy();
  unmount();
  forgetKeys();

  fakeApi({ [QUOTES]: signed, [KEY]: { keyId: TEST_KEY_ID, from: "seller", missing: true } });
  render(<SignedPrices agents={agents} budget={limit(400_000)} />);
  expect(await screen.findByText(/acmemail\.example has not put its key on its website/)).toBeTruthy();
  expect(screen.queryByText("Verified")).toBeNull();
  expect(screen.queryByText("Best fit")).toBeNull();
});

it("goes on when a seller does not answer, and asks a few offers only, every seller first", async () => {
  fakeApi({ [QUOTES]: (call: Call) => (JSON.stringify(call.body).includes("grow") ? Response.json({}, { status: 500 }) : signed(call)), [KEY]: published });
  render(<SignedPrices agents={agents} budget={limit(400_000)} />);
  expect(await screen.findByText("Best fit")).toBeTruthy();
  expect(row("Grow").getByText("No answer")).toBeTruthy();
  const many = Array.from({ length: 5 }, (_, index) => ({ ...agents[0], domain: `shop${index}.example` }) as FoundAgent);
  expect(offersToAsk(many).map(({ domain }) => domain)).toEqual([...many.map(({ domain }) => domain), "shop0.example"]);
});

it("says in Vois if the signature of the shown price fits", async () => {
  const quote = quotes.offer_start as Quote;
  const offer: VoisOffer = {
    kind: "catalog", id: "offer_start", seller: "AcmeMail", domain: "acmemail.example", title: "Start", quantity: 1, packGrams: null,
    currency: "IDR", period: "once", items: 99_000, shipping: 0, tax: null, total: null, stock: "unknown",
    source: "https://acmemail.example/", checkedAt: quote.issuedAt, sponsored: false, quote, handoff: "https://acmemail.example/",
  };
  const need = { product: "email", pieces: null, grams: null, budget: null, city: null, deadline: null };
  const show = (item: VoisOffer) => (
    <VoisOrder result={{ need, offers: [item], web: "ok" }} language="id" onEdit={() => {}} onCheckout={() => {}} onChoose={() => {}} />
  );
  fakeApi({ [KEY]: published });
  const { rerender } = render(show(offer));
  expect(await screen.findByText(/Terverifikasi: ditandatangani acmemail\.example/)).toBeTruthy();
  const changed = structuredClone(quote);
  changed.totals.total.amount -= 1;
  rerender(show({ ...offer, quote: changed }));
  expect(await screen.findByText(/Tanda tangannya tidak cocok/)).toBeTruthy();
});
