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
      "problem",
      "how-it-works",
      "search",
      "agents-talk",
      ...(deals ? ["example"] : []),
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

  it("labels every made-up seller as an example", () => {
    const { container } = render(<Home deals={deals} />);
    for (const element of container.querySelectorAll("main *")) {
      const text = element.textContent ?? "";
      const madeUp = /\$\s?\d|software\.example/;
      if (madeUp.test(text) && ![...element.children].some((child) => madeUp.test(child.textContent ?? ""))) {
        expect(element.closest("[data-example]")?.textContent, text).toMatch(/example/i);
      }
    }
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
