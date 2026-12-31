// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { extractOffers } from "@xvois/compiler";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Home } from "@/components/home";
import { homePageText, MAX_PAGE_CHARS } from "@/lib/agent/site";
import { fakeApi, refusal } from "./sites-fixture";

beforeEach(() => {
  fakeApi({ "GET /agent-manifest.json": refusal(404, "NOT_FOUND"), "GET /links.json": refusal(404, "NOT_FOUND") });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe.each([
  ["without deals", false],
  ["with deals", true],
])("the home page %s", (_name, deals) => {
  it("tells its story in one order, and every link inside the page leads somewhere", () => {
    const { container } = render(<Home deals={deals} />);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    const parts = [...container.querySelectorAll("section[id]")].map(({ id }) => id);
    expect(parts).toEqual([
      "agent-roles",
      "problem",
      "how-it-works",
      "search",
      "agents-talk",
      ...(deals ? ["price-requests"] : []),
      "open-access",
      "agent-chat",
      "trust",
      "where-it-fits",
      "questions",
      "start",
    ]);
    for (const link of container.querySelectorAll('a[href^="#"]')) {
      expect(parts, link.textContent ?? "").toContain(link.getAttribute("href")?.slice(1));
    }
  });

  it("gives the agent of this site all of its text, and none of the made-up prices", () => {
    render(<Home deals={deals} />);
    const text = homePageText(document);
    expect(text).toContain("XVOIS reads your public pages");
    expect(text).toContain("Can I stop my agent?");
    expect(text).not.toMatch(/\$\s?\d|software\.example/);
    expect(text.length).toBeLessThan(MAX_PAGE_CHARS);
  });

  it("offers nothing for sale to a program that reads its prices", () => {
    const { container } = render(<Home deals={deals} />);
    const html = `<!doctype html><html lang="en"><head><title>XVOIS</title></head><body>${container.innerHTML}</body></html>`;
    expect(extractOffers(html, "https://xvois.com/").offers).toEqual([]);
  });

  it("compares the two ways to get a price without an illustrative scenario", () => {
    const { container } = render(<Home deals={deals} />);
    const comparison = container.querySelector("#problem");
    expect(comparison?.querySelectorAll("h3")).toHaveLength(2);
    expect(comparison?.textContent).toContain("The seller approved the price.");
    expect(comparison?.textContent).not.toMatch(/Team plan|50 users|50 people/i);
    expect(Array.from(comparison?.querySelectorAll("li > ul") ?? [], (list) => list.children.length)).toEqual([3, 3]);
  });

  it("shows the product flow as visual cards without invented offers or demo links", () => {
    const { container } = render(<Home deals={deals} />);
    for (const visual of ["network", "onboarding", "agent-exchange", "onboarding-network"]) {
      expect(container.querySelector(`[data-home-visual="${visual}"]`), visual).not.toBeNull();
    }
    const search = container.querySelector('[data-home-visual="budget-search"]');
    expect(search?.querySelectorAll("fieldset button")).toHaveLength(3);
    expect(search?.textContent).toContain("Check the signature");
    expect(container.textContent).not.toMatch(/\$\s?\d|\b(?:IDR|USD|Rp)\s*\d|\.example\b/);
    expect(container.querySelector('a[href^="/demo/"]')).toBeNull();
    expect(screen.getAllByRole("link", { name: "Find sellers with Vois" })).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Create a Seller Agent" }).getAttribute("href")).toBe("/sites/new");
  });

  it("positions the product around commerce and links each audience to its next step", () => {
    const { container } = render(<Home deals={deals} />);
    expect(screen.getByRole("heading", { level: 1, name: "Commerce for the Agentic Web" })).toBeTruthy();
    const links = Array.from(container.querySelectorAll("main > :first-child a"));
    expect(links.map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
      ["Find sellers with Vois", "/vois"],
      ["Create a Seller Agent", "/sites/new"],
      ["Connect your own Buyer Agent", "/developers/buyer-setup"],
    ]);
    expect(links[0]?.classList.contains("bg-ink")).toBe(true);
    expect(links[1]?.classList.contains("bg-surface")).toBe(true);
    const roles = screen.getByRole("region", { name: "Who does each agent work for?" });
    expect(roles.textContent).toContain("Vois · XVOIS’s shopping assistant");
    expect(roles.textContent).toContain("Buyer Agent · Your own assistant");
    expect(roles.textContent).toContain("Seller Agent · The business’s agent");
  });

  it("says deal only where deals are switched on", () => {
    const { container } = render(<Home deals={deals} />);
    expect(/\bdeals?\b/i.test(container.textContent ?? "")).toBe(deals);
  });

  it("shows how to pause or remove an agent without promising instant propagation", () => {
    const { container } = render(<Home deals={deals} />);
    const topic = [...container.querySelectorAll("#questions details")].find((item) => item.textContent?.includes("Can I stop my agent?"));
    expect(topic?.textContent).toContain("Pause or remove it from your dashboard");
    expect(topic?.textContent).not.toContain("at once");
  });
});
