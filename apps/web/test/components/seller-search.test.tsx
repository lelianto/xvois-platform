// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SellerSearch } from "@/components/seller-search";
import { searchAmount, searchTranscript } from "@/lib/search-transcript";
import { fakeApi, refusal } from "./fake-api";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/search");
});

const SEARCH = "POST /api/search";
const WEBSITE = "POST /api/search/website";
const agent = { domain: "mail.example", name: "Mailer", offers: [{ title: "Start", price: "USD 9.00 per month" }] };
const site = (host: string) => ({ host, url: `https://${host}/pricing`, title: `Prices of ${host}` });
const need = (more: object = {}) => ({ kind: "need", agents: [], websites: [], articles: [], web: "searched", ...more });
const glance = (host: string, offers: object[] = [{ title: "Basic", price: "IDR 100,000 per month", sourceUrl: `https://${host}/pricing` }]) => ({
  host,
  url: `https://${host}/`,
  name: host,
  readAt: "2026-12-28T08:00:00.000Z",
  offers,
});

function ask(text: string) {
  fireEvent.change(screen.getByLabelText("What do you need?"), { target: { value: text } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
}

it("restores the last search and budget from this history entry", async () => {
  const budget = { amount: 150_000, currency: "IDR", billingUnit: "once" };
  window.history.replaceState({ buyerSearch: { query: "transactional email", budget } }, "", "/search");
  const api = fakeApi({ [SEARCH]: need() });
  render(<SellerSearch />);
  await screen.findByRole("heading", { name: "No listed prices within your limit" });
  expect(api.sent(SEARCH)).toEqual([{ text: "transactional email", budget }]);
  expect((screen.getByLabelText("Maximum listed price (optional)") as HTMLInputElement).value).toBe("150000");
  expect(window.location.search).toBe("");
});

it("asks for words first, and searches nothing without them", () => {
  const api = fakeApi({});
  render(<SellerSearch />);
  ask("  ");
  expect(screen.getByRole("alert").textContent).toContain("Say what you need");
  expect(document.activeElement).toBe(screen.getByLabelText("What do you need?"));
  expect(api.calls).toEqual([]);
});

it("shows agents first, and then other websites with their own label", async () => {
  const api = fakeApi({ [SEARCH]: need({ agents: [agent], websites: [site("other.example")] }), [WEBSITE]: glance("other.example") });
  render(<SellerSearch />);
  ask("email");
  const heading = await screen.findByRole("heading", { name: "2 results found" });
  await waitFor(() => expect(document.activeElement).toBe(heading));
  expect(screen.getByRole("link", { name: "Ask Mailer" }).getAttribute("href")).toBe("/agents/mail.example");
  const groups = screen.getAllByRole("heading", { level: 2 }).map(({ textContent }) => textContent);
  expect(groups.indexOf("With an agent")).toBeLessThan(groups.indexOf("Other websites"));
  expect(screen.getAllByText("Not joined")).toHaveLength(1);
  expect(api.sent(SEARCH)).toEqual([{ text: "email" }]);
});

it("sends a checked budget and links to the exact offer on the seller quote page", async () => {
  const api = fakeApi({
    [SEARCH]: need({ web: "skipped", agents: [{ ...agent, offers: [{ ...agent.offers[0], quoteOfferId: "offer_start" }] }] }),
  });
  render(<SellerSearch />);
  const settings = screen.getByText("Budget, billing and voice settings");
  expect(settings.closest("details")?.open).toBe(false);
  fireEvent.click(settings);
  fireEvent.click(screen.getByRole("radio", { name: "USD" }));
  fireEvent.click(screen.getByRole("radio", { name: "per month" }));
  const budget = screen.getByLabelText("Maximum listed price (optional)");
  fireEvent.change(budget, { target: { value: "10.001" } });
  ask("email");
  expect(screen.getByRole("alert").textContent).toContain("Enter an amount");
  expect(api.calls).toEqual([]);
  fireEvent.change(budget, { target: { value: "10.00" } });
  ask("email");
  const link = await screen.findByRole("link", { name: "Open quote for Start" });
  expect(screen.getByRole("heading", { name: "1 seller found" })).toBeTruthy();
  expect(screen.queryByText(/cannot search other websites/)).toBeNull();
  expect(link.getAttribute("href")).toBe("/agents/mail.example/quote?offer=offer_start");
  expect(await screen.findByText(/Your limit is USD 10.00 per month/)).toBeTruthy();
  expect(api.sent(SEARCH)).toEqual([{ text: "email", budget: { amount: 1_000, currency: "USD", billingUnit: "per_month" } }]);
});

it("fills the need and an Indonesian spoken budget without submitting the search", async () => {
  const api = fakeApi({ [SEARCH]: need() });
  class SpeechRecognition {
    onresult?: (event: { results: { transcript: string }[][] }) => void;
    onend?: () => void;
    start() {
      queueMicrotask(() => {
        this.onresult?.({ results: [[{ transcript: "layanan email transaksional dengan anggaran seratus lima puluh ribu rupiah per bulan" }]] });
        this.onend?.();
      });
    }
  }
  vi.stubGlobal("webkitSpeechRecognition", SpeechRecognition);
  render(<SellerSearch />);
  fireEvent.click(screen.getByText("Budget, billing and voice settings"));
  fireEvent.click(screen.getByRole("radio", { name: "Indonesian" }));
  const voice = screen.getByRole("button", { name: "Use voice" });
  const input = screen.getByLabelText("What do you need?");
  expect(input.parentElement?.contains(voice)).toBe(true);
  expect(voice.textContent).toBe("");
  fireEvent.click(voice);
  await screen.findByText("Review the message, then send it.");
  expect((screen.getByLabelText("What do you need?") as HTMLInputElement).value).toBe("layanan email transaksional");
  expect((screen.getByLabelText("Maximum listed price (optional)") as HTMLInputElement).value).toBe("150000");
  expect(api.calls).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByRole("heading", { name: "No listed prices within your limit" });
  expect(api.sent(SEARCH)).toEqual([
    { text: "layanan email transaksional", budget: { amount: 150_000, currency: "IDR", billingUnit: "per_month" } },
  ]);
});

it("keeps prior messages and uses one composer for revised budgets and new requests", async () => {
  const api = fakeApi({ [SEARCH]: need() });
  render(<SellerSearch />);
  ask("Email sending under Rp150.000 per month");
  await screen.findByRole("heading", { name: "No listed prices within your limit" });
  ask("maksimal Rp80.000");
  await waitFor(() => expect(api.sent(SEARCH)).toHaveLength(2));
  await screen.findByRole("heading", { name: "No listed prices within your limit" });
  ask("Payroll under $25");
  await waitFor(() => expect(api.sent(SEARCH)).toHaveLength(3));
  await screen.findByRole("heading", { name: "No listed prices within your limit" });
  const conversation = within(screen.getByRole("log", { name: "Vois conversation" }));
  expect(conversation.getAllByRole("article", { name: "Vois reply" })).toHaveLength(3);
  expect(conversation.getByText("maksimal Rp80.000")).toBeTruthy();
  expect(screen.getAllByRole("form", { name: "Message Vois" })).toHaveLength(1);
  expect(api.sent(SEARCH)).toEqual([
    { text: "Email sending", budget: { amount: 150_000, currency: "IDR", billingUnit: "per_month" } },
    { text: "Email sending", budget: { amount: 80_000, currency: "IDR", billingUnit: "per_month" } },
    { text: "Payroll", budget: { amount: 2_500, currency: "USD", billingUnit: "once" } },
  ]);
});

it("applies a conversational rupiah budget to the last search instead of searching for budget websites", async () => {
  const api = fakeApi({ [SEARCH]: need({ websites: [site("other.example")] }), [WEBSITE]: glance("other.example") });
  render(<SellerSearch />);

  ask("budget saya maksimal 100000");
  expect(screen.getByRole("alert").textContent).toContain("looking for first");
  expect(api.sent(SEARCH)).toEqual([]);

  ask("cari layanan email transaksional");
  await screen.findByRole("heading", { name: "1 website found" });
  ask("budget saya maksimal 100000");
  await screen.findByRole("heading", { name: "1 website found" });
  ask("anggaran saya Rp125.000 per bulan");
  await screen.findByRole("heading", { name: "1 website found" });
  ask("budget saya maksimal 110000");
  await screen.findByRole("heading", { name: "1 website found" });

  expect(api.sent(SEARCH)).toEqual([
    { text: "cari layanan email transaksional" },
    { text: "cari layanan email transaksional", budget: { amount: 100_000, currency: "IDR", billingUnit: "once" } },
    { text: "cari layanan email transaksional", budget: { amount: 125_000, currency: "IDR", billingUnit: "per_month" } },
    { text: "cari layanan email transaksional", budget: { amount: 110_000, currency: "IDR", billingUnit: "per_month" } },
  ]);
});

it.each(["budget saya cuma 100000", "anggaran saya hanya 100 ribu", "cuma 100 ribu aja", "budgetnya mentok Rp100.000"])(
  "keeps the topic when the buyer says %s",
  async (message) => {
    const api = fakeApi({ [SEARCH]: need({ agents: [agent], web: "skipped" }) });
    render(<SellerSearch />);
    ask("cari layanan email transaksional");
    await screen.findByRole("heading", { name: "1 seller found" });

    ask(message);
    await screen.findByRole("heading", { name: "1 seller found" });
    expect(api.sent(SEARCH)).toEqual([
      { text: "cari layanan email transaksional" },
      { text: "cari layanan email transaksional", budget: { amount: 100_000, currency: "IDR", billingUnit: "once" } },
    ]);
  },
);

it("asks for a clear budget without searching for the budget words", async () => {
  const api = fakeApi({ [SEARCH]: need({ agents: [agent], web: "skipped" }) });
  render(<SellerSearch />);
  ask("cari layanan email transaksional");
  await screen.findByRole("heading", { name: "1 seller found" });

  ask("budget saya cuma sedikit");
  expect(screen.getByRole("alert").textContent).toContain("Enter a budget amount");
  expect(api.sent(SEARCH)).toEqual([{ text: "cari layanan email transaksional" }]);

  ask("budget hotel under $25");
  await screen.findByRole("heading", { name: "1 seller found" });
  expect(api.sent(SEARCH).at(-1)).toEqual({ text: "budget hotel", budget: { amount: 2_500, currency: "USD", billingUnit: "once" } });
});

it("announces when no listed price matches the budget", async () => {
  fakeApi({ [SEARCH]: need() });
  render(<SellerSearch />);
  fireEvent.change(screen.getByLabelText("Maximum listed price (optional)"), { target: { value: "50.00" } });
  ask("email");
  const heading = await screen.findByRole("heading", { name: "No listed prices within your limit" });
  await waitFor(() => expect(document.activeElement).toBe(heading));
  expect(screen.getByText("Try a different budget, billing unit or search phrase.")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Listed prices within your limit" })).toBeNull();
});

it("explains a currency mismatch without silently converting the buyer's budget", async () => {
  const api = fakeApi({ [SEARCH]: need({ otherCurrencies: ["IDR"] }) });
  render(<SellerSearch />);
  fireEvent.change(screen.getByLabelText("Maximum listed price (optional)"), { target: { value: "100" } });
  ask("transactional email");
  expect(await screen.findByText(/Matching sellers list prices in IDR/)).toBeTruthy();
  expect(api.sent(SEARCH)).toEqual([{ text: "transactional email", budget: { amount: 10_000, currency: "USD", billingUnit: "once" } }]);
});

it.each([
  ["$150", "USD", 15_000],
  ["150 dollars", "USD", 15_000],
  ["one hundred and fifty dollars", "USD", 15_000],
  ["€150,50", "EUR", 15_050],
  ["one hundred and fifty euros", "EUR", 15_000],
  ["£150", "GBP", 15_000],
  ["Rp150.000", "IDR", 150_000],
] as const)("recognizes a spoken or typed budget of %s", (amount, currency, minorAmount) => {
  expect(searchTranscript(`Transactional email service under ${amount} per month`)).toEqual({
    text: "Transactional email service",
    budget: { amount: minorAmount, currency, billingUnit: "per_month" },
  });
});

it("uses the currency typed with the budget without opening the settings", async () => {
  const api = fakeApi({ [SEARCH]: need() });
  render(<SellerSearch />);
  fireEvent.change(screen.getByLabelText("Maximum listed price (optional)"), { target: { value: "€150,50" } });
  expect(screen.getByText(/EUR · one-time/)).toBeTruthy();
  ask("transactional email");
  await screen.findByRole("heading", { name: "No listed prices within your limit" });
  expect(api.sent(SEARCH)).toEqual([{ text: "transactional email", budget: { amount: 15_050, currency: "EUR", billingUnit: "once" } }]);
});

it("keeps an explicitly conflicting pair of currency markers invalid", () => {
  expect(searchAmount("€150 USD", "USD")).toBe("invalid");
});

it("reads each website once, and shows the price with its source, its time and the way to the website", async () => {
  const names = ["a.example", "b.example", "c.example"];
  const api = fakeApi({
    [SEARCH]: need({ websites: names.map(site), articles: [site("list.example")] }),
    [WEBSITE]: ({ body }: { body: unknown }) => {
      const { hostname } = new URL((body as { url: string }).url);
      if (hostname === "b.example") return refusal(422, "BLOCKED_BY_ROBOTS", "x");
      return glance(hostname, hostname === "c.example" ? [] : undefined);
    },
  });
  render(<SellerSearch />);
  ask("catering");
  const row = async (host: string) => within((await screen.findByRole("heading", { name: host })).closest("li") as HTMLElement);
  expect(await (await row("a.example")).findByText("IDR 100,000 per month")).toBeTruthy();
  expect((await row("a.example")).getByText(/^Read on 28 December 2026/)).toBeTruthy();
  const open = (await row("a.example")).getByRole("link", { name: /Open website/ });
  expect(open.getAttribute("href")).toBe("https://a.example/pricing");
  expect(open.getAttribute("rel")).toContain("noopener");
  expect(await (await row("b.example")).findByText(/asks programs not to read/)).toBeTruthy();
  expect(await (await row("c.example")).findByText("XVOIS found no price it could read.")).toBeTruthy();
  // Typing draws the page again, and an article is never read: its prices belong to others.
  fireEvent.change(screen.getByLabelText("What do you need?"), { target: { value: "catering for ten" } });
  await new Promise((done) => setTimeout(done, 20));
  expect(api.sent(WEBSITE)).toEqual(names.map((host) => ({ url: `https://${host}/pricing` })));
});

it("opens an address from a link at once, and leaves a need in a link to the button", async () => {
  const api = fakeApi({ [SEARCH]: { kind: "address", host: "a.example", websites: [site("a.example")] }, [WEBSITE]: glance("a.example") });
  const { unmount } = render(<SellerSearch initial="a.example" />);
  expect(await screen.findByRole("heading", { name: "a.example has no agent on XVOIS yet" })).toBeTruthy();
  unmount();
  render(<SellerSearch initial="cheap catering" />);
  expect((screen.getByLabelText("What do you need?") as HTMLInputElement).value).toBe("cheap catering");
  expect(api.sent(SEARCH)).toEqual([{ text: "a.example" }]);
});

it("never links to anything but a web address", async () => {
  fakeApi({ [SEARCH]: need({ websites: [{ ...site("a.example"), url: "javascript:alert(1)" }] }), [WEBSITE]: refusal(400, "INVALID_URL", "x") });
  render(<SellerSearch />);
  ask("catering");
  await screen.findByRole("heading", { name: "a.example" });
  expect(screen.queryByRole("link", { name: /Open website/ })).toBeNull();
});

it.each([
  ["off", /cannot search other websites/],
  ["limited", /reached its limit/],
  ["failed", /does not answer right now/],
])("explains when the web search is %s", async (web, words) => {
  fakeApi({ [SEARCH]: need({ web }) });
  render(<SellerSearch />);
  ask("catering");
  expect(await screen.findByText(words)).toBeTruthy();
});

it("shows a failed search and keeps the words", async () => {
  fakeApi({ [SEARCH]: refusal(429, "RATE_LIMITED", "Too many requests. Try again shortly.") });
  render(<SellerSearch />);
  ask("catering");
  expect((await screen.findByRole("alert")).textContent).toContain("Too many requests");
  expect((screen.getByLabelText("What do you need?") as HTMLInputElement).value).toBe("catering");
});

it("sends the wish of an owner to be left out", async () => {
  const api = fakeApi({ "POST /api/reports": { received: true } });
  render(<SellerSearch />);
  fireEvent.click(screen.getByText("Budget, billing and voice settings"));
  fireEvent.click(screen.getByRole("button", { name: "Leave my website out" }));
  const form = within(screen.getByLabelText("Your website").closest("form") as HTMLElement);
  fireEvent.click(form.getByRole("button", { name: "Send" }));
  expect(screen.getByRole("alert").textContent).toContain("yourshop.com");
  fireEvent.change(screen.getByLabelText("Your website"), { target: { value: "https://www.mine.example/x" } });
  fireEvent.click(form.getByRole("button", { name: "Send" }));
  expect(await screen.findByText(/A person at XVOIS checks this/)).toBeTruthy();
  expect(api.sent("POST /api/reports")).toEqual([
    { domain: "www.mine.example", reason: "Asks XVOIS to leave this website out of the search." },
  ]);
});
