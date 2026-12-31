// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import AgentPage, { generateMetadata } from "@/app/agents/[domain]/page";
import { DOMAIN, fakeApi } from "./sites-fixture";

const found = vi.hoisted(() => ({ find: vi.fn(), owner: vi.fn() }));
vi.mock("@/lib/server/sellers", () => ({
  getSellers: () => ({ find: found.find }),
  isLive: (seller: { live: boolean }) => seller.live,
}));
vi.mock("@/lib/server/platform", () => ({ publicUrlFromEnv: () => "https://xvois.com", getPlatform: () => ({ claims: { owner: found.owner } }) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "WhatsApp/2.23" }) }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("404");
  },
}));

const seller = (change: object = {}) => ({
  domain: DOMAIN,
  name: "Harbor <b>Hotel</b>",
  live: true,
  approved: () => ({
    offers: [
      {
        id: "sea",
        title: "Sea room",
        requestSchema: { type: "object", properties: {} },
        price: { priceType: "fixed", amount: { amount: 8000, currency: "USD" }, billingUnit: "per_night", tax: { treatment: "included" }, fees: [] },
        source: { url: `https://${DOMAIN}/rooms` },
      },
    ],
    pages: [{ url: "javascript:alert(1)", title: "Rooms", text: "Twelve rooms." }],
  }),
  ...change,
});
const props = (domain = DOMAIN) => ({ params: Promise.resolve({ domain }) });

beforeEach(() => {
  found.find.mockReset().mockResolvedValue(seller());
  found.owner.mockReset().mockResolvedValue({ status: "verified", hosts: [DOMAIN], verifiedAt: "2026-12-24T08:00:00.000Z" });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("shows what the agent knows, its prices and the proof, with website text as plain text", async () => {
  render(await AgentPage(props()));
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Ask Harbor <b>Hotel</b>");
  expect(screen.getByText("Domain proven since 24 December 2026")).toBeTruthy();
  expect(screen.getByText("USD 80.00 per night")).toBeTruthy();
  expect(screen.getByText("javascript:alert(1)").closest("a")).toBeNull();
  const metadata = await generateMetadata(props());
  expect(metadata.title).toBe(`Ask Harbor <b>Hotel</b> (${DOMAIN})`);
  expect(metadata.openGraph).toMatchObject({ title: "Ask Harbor <b>Hotel</b> for a price", url: `/agents/${DOMAIN}` });
  expect(metadata.description).toBe(`Sea room: USD 80.00 per night. Approved by the owner of ${DOMAIN}.`);
});

it("claims no proof without a valid one, also when it cannot be read", async () => {
  found.owner.mockResolvedValue({ status: "missing", hosts: [DOMAIN], verifiedAt: "2026-12-24T08:00:00.000Z" });
  render(await AgentPage(props()));
  expect(screen.queryByText(/Domain proven/)).toBeNull();

  cleanup();
  vi.spyOn(console, "error").mockImplementationOnce(() => {});
  found.owner.mockRejectedValue(new Error("down"));
  render(await AgentPage(props()));
  expect(screen.getByText(/no current proof/)).toBeTruthy();
});

it("finds the proof of a www site under its domain, and only for the hosts it covers", async () => {
  const host = `www.${DOMAIN}`;
  found.find.mockResolvedValue(seller({ domain: host }));
  found.owner.mockImplementation(async (name: string) =>
    name === DOMAIN ? { status: "verified", hosts: [DOMAIN, host], verifiedAt: "2026-12-24T08:00:00.000Z" } : undefined,
  );
  render(await AgentPage(props(host)));
  expect(screen.getByText(/Domain proven since/)).toBeTruthy();

  cleanup();
  found.owner.mockResolvedValue({ status: "verified", hosts: [DOMAIN], verifiedAt: "2026-12-24T08:00:00.000Z" });
  render(await AgentPage(props(host)));
  expect(screen.queryByText(/Domain proven since/)).toBeNull();
});

it("names the owner as the source of what is not on the website", async () => {
  const { offers } = seller().approved();
  const given = { ...offers[0], id: "own", title: "Breakfast", source: { adapter: "owner", url: `https://${DOMAIN}/` } };
  const approved = () => ({ offers: [...offers, given], pages: [], facts: ["Open on Sundays."], ownerNotes: { sea: "tax is included" } });
  found.find.mockResolvedValue(seller({ approved }));
  render(await AgentPage(props()));
  expect(screen.getByText("According to the owner: tax is included")).toBeTruthy();
  expect(screen.getByText("According to the owner, not on the website")).toBeTruthy();
  expect(screen.getByText("Open on Sundays.")).toBeTruthy();
});

it("leads buyers to the place that the owner approved, and names it", async () => {
  const { offers, pages } = seller().approved();
  const show = async (buyLinks: object) => {
    cleanup();
    found.find.mockResolvedValue(seller({ approved: () => ({ offers: [...offers, { ...offers[0], id: "land", title: "Land room" }], pages, buyLinks }) }));
    render(await AgentPage(props()));
    return screen.queryAllByTestId("buy").map((link) => [link.getAttribute("href"), link.textContent]);
  };
  const newTab = "(opens a new tab)";
  expect(await show({ general: "https://pay.example/", offers: { sea: "https://wa.me/6281234567890" } })).toEqual([
    ["https://wa.me/6281234567890", `WhatsApp +6281234567890 for Sea room ${newTab}`],
    ["https://pay.example/", `Continue at pay.example ${newTab}`],
  ]);
  expect(screen.getByText(/You buy from the seller, not from XVOIS/)).toBeTruthy();
  expect(await show({ general: "mailto:sales@shop.example", offers: {} })).toEqual([["mailto:sales@shop.example", "Email sales@shop.example"]]);
  // The general address is left out when every price has its own.
  expect(await show({ general: "https://a.example/", offers: { sea: "https://b.example/", land: "https://c.example/" } })).toHaveLength(2);
  expect(await show({ general: "javascript:alert(1)", offers: {} })).toEqual([]);
});

it("shows a look-alike name raw and warns", async () => {
  found.find.mockResolvedValue(seller({ domain: "xn--pple-43d.example" }));
  render(await AgentPage(props("xn--pple-43d.example")));
  expect(screen.getByText("xn--pple-43d.example")).toBeTruthy();
  expect(screen.getByText(/can look like other letters/)).toBeTruthy();
});

it("gives 404 for an unknown, a paused and a broken name", async () => {
  found.find.mockResolvedValue(undefined);
  await expect(AgentPage(props())).rejects.toThrow("404");
  await expect(generateMetadata(props())).rejects.toThrow("404");
  found.find.mockResolvedValue(seller({ live: false }));
  await expect(AgentPage(props())).rejects.toThrow("404");
  await expect(AgentPage(props("%E0%A4%A"))).rejects.toThrow("404");
});

it("asks the public A2A address and sends a report", async () => {
  const api = fakeApi({
    [`POST /agents/${DOMAIN}/a2a`]: {
      result: { message: { parts: [{ text: "USD 80" }, { data: { answered: true, sources: [`https://${DOMAIN}/rooms`] } }] } },
    },
    "POST /api/reports": { received: true },
  });
  render(await AgentPage(props()));
  fireEvent.click(screen.getByRole("button", { name: "How much is Sea room?" }));
  expect((await screen.findByTestId("site-answer")).textContent).toContain("USD 80");

  fireEvent.click(screen.getByRole("button", { name: "Report this agent" }));
  expect(document.activeElement).toBe(screen.getByLabelText("What is wrong?"));
  fireEvent.click(screen.getByRole("button", { name: "Send the report" }));
  expect(screen.getByRole("alert").textContent).toContain("Say what is wrong");
  fireEvent.change(screen.getByLabelText("What is wrong?"), { target: { value: "Wrong price." } });
  fireEvent.click(screen.getByRole("button", { name: "Send the report" }));
  await screen.findByText(/received your report/);
  expect(api.sent("POST /api/reports")).toEqual([{ domain: DOMAIN, reason: "Wrong price." }]);
});
