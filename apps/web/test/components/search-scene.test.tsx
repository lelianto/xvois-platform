// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SearchScene } from "@/components/home/search-scene";
import { spanOf } from "@/lib/scene-beats";
import { overBudget, SEARCH_EXAMPLES, searchBeats, shopAt, winnerOf } from "@/lib/search-scene";
import { playScene, see, stopClock, wait } from "./scene-clock";

afterEach(() => {
  stopClock();
  cleanup();
  vi.unstubAllGlobals();
});

describe("the made-up searches", () => {
  it.each(SEARCH_EXAMPLES.map((example) => [example.id, example] as const))("%s ends with the cheapest shop that can sell", (_id, example) => {
    const winner = shopAt(example, winnerOf(example));
    expect(overBudget(example, winner)).toBe(false);
    expect(winner.full).toBeUndefined();
    for (const shop of example.shops) {
      expect(shop.name).toMatch(/\.example$/);
      if (shop.price < winner.price) expect(shop.full).toBeTruthy();
    }
    expect(example.shops.some((shop) => overBudget(example, shop))).toBe(true);
    expect(example.request).toContain(`$${example.limit}`);
  });

  it("last 8 to 14 seconds and hold the result for 2 to 3 of them", () => {
    for (const example of SEARCH_EXAMPLES) {
      const beats = searchBeats(example);
      const total = beats.reduce((sum, { ms }) => sum + ms, 0);
      expect(total).toBeGreaterThanOrEqual(8_000);
      expect(total).toBeLessThanOrEqual(14_000);
      const { start, end } = spanOf(beats, "done");
      expect(end).toBe(total);
      expect(end - start).toBeGreaterThanOrEqual(2_000);
      expect(end - start).toBeLessThanOrEqual(3_000);
    }
  });

  it("ask everyone at once and hear back one by one", () => {
    for (const example of SEARCH_EXAMPLES) {
      const beats = searchBeats(example);
      const { start } = spanOf(beats, "ask");
      let clock = 0;
      const heard = new Map<number, number>();
      for (const beat of beats) {
        for (const shop of beat.answered) if (!heard.has(shop)) heard.set(shop, clock);
        clock += beat.ms;
      }
      expect(example.shops.map((_, index) => heard.get(index))).toEqual(example.shops.map(({ takes }) => start + takes));
      expect(new Set(heard.values()).size).toBe(3);
    }
  });
});

describe("the search scene", () => {
  const play = (still = false) => playScene(<SearchScene />, still);
  /** The result counts while it can be seen. One that has faded out may still be in the page for a moment. */
  const ended = () => screen.queryAllByText("Verified").some((element) => !element.closest('[style*="opacity: 0;"]'));
  const shown = () => screen.getAllByRole("button", { pressed: true }).map(({ textContent }) => textContent);

  it("is finished in the page that the server sends", () => {
    render(<SearchScene />);
    expect(ended()).toBe(true);
    expect(screen.getByText("Check the signature")).toBeTruthy();
    expect(screen.getByText(/^An example search\./)).toBeTruthy();
  });

  it("starts when it is in view and goes on to the next search by itself", async () => {
    await play();
    await wait(3);
    expect(ended()).toBe(false);
    see(true);
    await wait(12);
    expect(ended()).toBe(true);
    expect(shown()).toEqual(["Shoes"]);
    await wait(4);
    expect(shown()).toEqual(["Hotel"]);
    expect(ended()).toBe(false);
  });

  it("stops out of view, and while a step is open", async () => {
    await play();
    see(true);
    await wait(2);
    see(false);
    await wait(20);
    expect(ended()).toBe(false);
    see(true);
    const step = screen.getAllByRole("button", { name: /^Read the request/ })[0] as HTMLElement;
    fireEvent.click(step);
    expect(step.getAttribute("aria-expanded")).toBe("true");
    await wait(20);
    expect(ended()).toBe(false);
    fireEvent.click(step);
    await wait(11);
    expect(ended()).toBe(true);
  });

  it("shows each finished search at once to people who ask for less motion", async () => {
    await play(true);
    see(true);
    expect(ended()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Hotel" }));
    expect(ended()).toBe(true);
    expect(screen.getByText("hillview.example has no free room")).toBeTruthy();
    // Without motion nothing would bring the new search in, so it may not wait outside its place, and the old one is gone.
    expect(screen.queryByText("stride.example costs the least")).toBeNull();
    for (const name of screen.getAllByText("seaside.example")) {
      expect(name.closest('[style*="opacity: 0;"], [style*="translateY"]')).toBeNull();
    }
    await wait(20);
    expect(shown()).toEqual(["Hotel"]);
  });
});
