// @vitest-environment jsdom
import type { ResultCounts, SiteResults as Results } from "@xvois/onboarding/contract";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BuyButton } from "@/components/sites/buy-button";
import { ResultsSummary, SiteResults, useResults } from "@/components/sites/site-results";
import { DOMAIN, fakeApi, refusal } from "./sites-fixture";

const PATH = `GET /api/sites/${DOMAIN}/results`;
const nothing: ResultCounts = { questions: 0, unanswered: 0, quotes: 0, linksGiven: 0, clicks: 0 };
const results = (page: Partial<ResultCounts> = {}, agent: Partial<ResultCounts> = {}): Results => ({
  days: 30,
  since: "2026-11-25T00:00:00.000Z",
  page: { ...nothing, ...page },
  agent: { ...nothing, ...agent },
});

function Loaded() {
  const loaded = useResults(DOMAIN, true);
  return <SiteResults results={loaded} share={<a href="/share">Share your agent</a>} />;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the results of an agent", () => {
  it("shows who asked, and says what cannot be known instead of a zero", async () => {
    fakeApi({ [PATH]: results({ questions: 1_200, unanswered: 4, clicks: 3 }, { questions: 7, linksGiven: 2 }) });
    render(<Loaded />);
    expect(await screen.findByRole("row", { name: "Questions 1,200 7" })).toBeTruthy();
    expect(screen.getByRole("row", { name: "Questions without a clear answer 4 0" })).toBeTruthy();
    expect(screen.getByRole("row", { name: "Buy link given in an answer Always shown 2" })).toBeTruthy();
    expect(screen.getByRole("row", { name: "Buy link opened, about 3 Unknown" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Share your agent" })).toBeNull();
  });

  it("adds both up in the summary, and never adds what is unknown", () => {
    render(<ResultsSummary results={results({ questions: 5, clicks: 3 }, { questions: 7, quotes: 2 })} />);
    expect(screen.getAllByRole("definition").map((figure) => figure.textContent)).toEqual(["12", "0", "2", "3"]);
  });

  it("shows connected checkout and verified production orders even before the agent has traffic", async () => {
    fakeApi({ [PATH]: { ...results(), checkout: { status: "connected", verifiedOrders: 2 } } });
    render(<Loaded />);
    expect(await screen.findByText("Connected to Vois")).toBeTruthy();
    expect(screen.getByText("Verified orders from agents")).toBeTruthy();
    expect(screen.getByText("2")).toBeTruthy();
  });

  it("says what to do while nobody has asked", async () => {
    fakeApi({ [PATH]: results() });
    render(<Loaded />);
    expect(await screen.findByText(/Nobody has asked your agent yet/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Share your agent" })).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("does not show a zero when the numbers could not be loaded", async () => {
    fakeApi({ [PATH]: refusal(500, "ACTION_FAILED") });
    render(<Loaded />);
    expect(await screen.findByText(/could not be loaded/)).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Share your agent" })).toBeNull();
    expect(screen.queryByText(/Nobody has asked/)).toBeNull();
  });
});

describe("the buy button", () => {
  it("tells about a click, and still leads to the seller when that fails", () => {
    const api = fakeApi({ "POST /api/clicks": refusal(500, "ACTION_FAILED") });
    render(<BuyButton domain={DOMAIN} to="https://pay.example/room" />);
    const link = screen.getByRole("link", { name: /Continue at pay\.example/ });
    expect(link.getAttribute("href")).toBe("https://pay.example/room");
    expect(fireEvent.click(link)).toBe(true);
    fireEvent(link, new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    fireEvent(link, new MouseEvent("auxclick", { bubbles: true, button: 2 }));
    expect(api.sent("POST /api/clicks")).toEqual([{ domain: DOMAIN }, { domain: DOMAIN }]);
  });
});
