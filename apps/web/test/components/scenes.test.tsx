// @vitest-environment jsdom
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentsStory } from "@/components/home/agents-story";
import { DealStory } from "@/components/home/deal-story";
import { NetworkScene, SmallNetwork } from "@/components/home/network-scene";
import { SealScene } from "@/components/home/seal-scene";
import { WebsiteStory } from "@/components/home/website-story";
import { FEW_BRANDS, INNER_BRANDS, OUTER_BRANDS } from "@/lib/agent-brands";
import { AGENTS_BEATS, AGENTS_ROUND_MS, CARD, COPY, QUESTION, QUOTE } from "@/lib/agents-scene";
import { ACTIVE, DEAL_BEATS, DEAL_ROUND_MS, LEAVES, RULE_TICKS, SIGN, TOTAL } from "@/lib/deal-scene";
import {
  askerAt,
  EXCHANGE_MS,
  BUBBLE,
  INNER_RADIUS,
  innerShareAt,
  LINE_DOTS,
  NETWORK_BEATS,
  NETWORK_ROUND_MS,
  onRing,
  OPENS_MS,
  PHONE_DOTS,
  TURN_MS,
  shareAt,
} from "@/lib/network-scene";
import { along, spanOf, type Track } from "@/lib/scene-beats";
import { SEAL, SEAL_BEATS } from "@/lib/seal-scene";
import { searchBeats, SEARCH_EXAMPLES } from "@/lib/search-scene";
import { priceTracks, SHAPE, TRACKS, WEBSITE_BEATS, WEBSITE_ROUND_MS } from "@/lib/website-scene";
import { drawn, playScene, see, stopClock, wait } from "./scene-clock";

afterEach(() => {
  stopClock();
  cleanup();
  vi.unstubAllGlobals();
});

const lengthOf = (beats: ReadonlyArray<{ ms: number }>) => beats.reduce((sum, { ms }) => sum + ms, 0);

describe("the timing of the scenes", () => {
  it("gives each round 8 to 16 seconds, and no two scenes the same", () => {
    const all = [NETWORK_BEATS, WEBSITE_BEATS, AGENTS_BEATS, DEAL_BEATS, ...SEARCH_EXAMPLES.slice(0, 1).map(searchBeats)].map(lengthOf);
    for (const ms of all) {
      expect(ms).toBeGreaterThanOrEqual(8_000);
      expect(ms).toBeLessThanOrEqual(16_000);
    }
    expect(new Set(all).size).toBe(all.length);
  });

  it("holds each result for 2 to 3 seconds", () => {
    const holds = [spanOf(NETWORK_BEATS.slice(0, 5), "hold"), spanOf(WEBSITE_BEATS, "answer"), spanOf(AGENTS_BEATS, "hold"), spanOf(DEAL_BEATS, "hold")];
    for (const { start, end } of holds) {
      expect(end - start).toBeGreaterThanOrEqual(2_000);
      expect(end - start).toBeLessThanOrEqual(3_000);
    }
  });

  const prices = [0, 1, 2].flatMap((index) => Object.entries(priceTracks(index)).map(([name, track]) => [`price ${index} ${name}`, track]));
  const tracks = [
    ["website", WEBSITE_ROUND_MS, [...Object.entries(SHAPE), ...Object.entries(TRACKS), ...prices]],
    [
      "agents",
      AGENTS_ROUND_MS,
      [...Object.entries(QUOTE), ...Object.entries(COPY), ...Object.entries(CARD), ...Object.entries(QUESTION)],
    ],
    [
      "deal",
      DEAL_ROUND_MS,
      [...Object.entries(ACTIVE), ...Object.entries(SIGN), ["total", TOTAL], ["leaves", LEAVES], ...Object.entries(RULE_TICKS)],
    ],
    ["seal", lengthOf(SEAL_BEATS), Object.entries(SEAL)],
  ] as Array<[string, number, Array<[string, Track]>]>;
  /** Nothing may jump where one round ends and the next one starts, unless it cannot be seen there. */
  const unseen = ["addressY", "scanY", "pointerX", "pointerY", "key", "x"];
  it.each(tracks)("%s ends each round as it starts the next one", (_scene, end, list) => {
    for (const [name, track] of list) {
      const times = track.map(([ms]) => ms);
      expect(times, name).toEqual([...times].sort((a, b) => a - b));
      if (unseen.includes(name) || / (y|scale)$/.test(name)) continue;
      expect(along(track, end), name).toBeCloseTo(along(track, 0), 5);
    }
  });
});

describe("a message between two agents", () => {
  it("starts and arrives quickly, and is slow where people read it", () => {
    const { x } = QUESTION;
    const [start, end] = [x[1]?.[0] ?? 0, x[2]?.[0] ?? 0];
    const way = (from: number, to: number) => {
      const place = (share: number) => along(x, start + (end - start) * share);
      return (place(to) - place(from)) / (place(1) - place(0));
    };
    expect(end - start).toBeGreaterThan(2_000);
    expect(way(0, 0.25)).toBeGreaterThan(0.35);
    expect(way(0.25, 0.75)).toBeLessThan(0.25);
    expect(way(0.75, 1)).toBeGreaterThan(0.35);
    for (let share = 0; share < 1; share += 0.01) expect(way(share, share + 0.01)).toBeGreaterThanOrEqual(0);
  });
});

describe("the ring of agents", () => {
  it("shows 14 on a computer and 8 on a phone, each with a file that exists", () => {
    expect(OUTER_BRANDS).toHaveLength(8);
    expect(INNER_BRANDS).toHaveLength(6);
    expect(new Set([...OUTER_BRANDS, ...INNER_BRANDS].map(({ name }) => name)).size).toBe(14);
    for (const { name, src } of [...OUTER_BRANDS, ...INNER_BRANDS, ...FEW_BRANDS]) {
      expect(existsSync(resolve(process.cwd(), `apps/web/public${src}`)), name).toBe(true);
    }
  });

  it("goes on where the last round stopped", () => {
    const rings = [(now: number) => shareAt(3, 8, now, TURN_MS), (now: number) => innerShareAt(2, 6, now, 8)];
    for (const share of rings) {
      for (let now = 0; now < 8 * NETWORK_ROUND_MS; now += 16) {
        const before = onRing(share(now));
        const after = onRing(share(now + 16));
        expect(Math.hypot(before.x - after.x, before.y - after.y), String(now)).toBeLessThan(0.05);
      }
    }
  });

  // The radius of the outer ring on a phone, a small laptop and a computer, and of the circle of XVOIS.
  it.each([
    ["phone", 142, 32],
    ["laptop", 196, 40],
    ["computer", 208, 40],
  ] as const)("never lets two things touch or covers the line, on a %s", (screen, radius, hub) => {
    const phone = screen === "phone";
    const badge = phone ? 16 : 20;
    // Half of the widest bubble.
    const bubble = phone ? { x: 76, y: 18 } : { x: 100, y: 20 };
    const inner = phone ? 0 : 6;
    const dots = inner ? LINE_DOTS : LINE_DOTS.slice(0, PHONE_DOTS);
    const at = (share: number, far: number) => ({ x: onRing(share).x * far, y: onRing(share).y * far });
    const between = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
    for (let now = 0; now < 8 * NETWORK_ROUND_MS; now += 50) {
      const order = Math.floor(now / EXCHANGE_MS);
      const asker = askerAt(8, order * EXCHANGE_MS, (order % 2) as 0 | 1);
      const line = shareAt(asker, 8, now, TURN_MS);
      const badges = [
        ...Array.from({ length: 8 }, (_, index) => at(shareAt(index, 8, now, TURN_MS), radius)),
        ...Array.from({ length: inner }, (_, index) => at(innerShareAt(index, 6, now, 8), radius * INNER_RADIUS)),
      ];
      const end = at(line, radius);
      const middle = { x: end.x * BUBBLE.x, y: end.y - Math.sign(end.y) * (phone ? BUBBLE.phone : BUBBLE.towards) };
      badges.forEach((one, index) => {
        for (const other of badges.slice(index + 1)) expect(between(one, other), `badges at ${now}`).toBeGreaterThan(2 * badge + 4);
        expect(between(one, { x: 0, y: 0 }), `XVOIS at ${now}`).toBeGreaterThan(hub + badge);
        if (now - order * EXCHANGE_MS < OPENS_MS) return;
        const x = Math.abs(one.x - middle.x) - bubble.x;
        const y = Math.abs(one.y - middle.y) - bubble.y;
        expect(Math.hypot(Math.max(x, 0), Math.max(y, 0)), `bubble and ${index} at ${now}`).toBeGreaterThan(badge);
        for (const reach of dots) expect(between(one, at(line, radius * reach)), `line at ${now}`).toBeGreaterThan(badge + 2);
      });
      for (const reach of dots) {
        const dot = at(line, radius * reach);
        expect(between(dot, { x: 0, y: 0 })).toBeGreaterThan(hub);
        expect(Math.abs(dot.y - middle.y), `words over the line at ${now}`).toBeGreaterThan(bubble.y);
      }
    }
  });

  it("lets another agent ask each time, near the top and then near the bottom", () => {
    let last = -1;
    const all = new Set<number>();
    for (let count = 0; count < 24; count += 1) {
      const exchange = (count % 2) as 0 | 1;
      const start = count * EXCHANGE_MS;
      const asker = askerAt(8, start, exchange);
      const { y } = onRing(shareAt(asker, 8, start + EXCHANGE_MS / 2, TURN_MS));
      expect(exchange === 0 ? -y : y).toBeGreaterThan(0.8);
      expect(asker).not.toBe(last);
      last = asker;
      all.add(asker);
    }
    expect(all.size).toBe(8);
  });
});

/** How a scene looks now: every style that the clock sets. */
const picture = async () => {
  await drawn();
  return [...document.querySelectorAll("[data-example] [style]")].map((element) => element.getAttribute("style")).join("|");
};

describe.each([
  ["the agents around XVOIS", <NetworkScene key="a" />, /^An example\. Many AI agents/, "Verified"],
  ["the website that becomes an agent", <WebsiteStory key="b" />, /^An example\. The address/, "Live"],
  ["the two agents", <AgentsStory key="c" />, /^An example\. A buyer’s agent/, "Verified"],
  ["the price request", <DealStory key="f" />, /^An example\. A buyer with 50 people/, "Agreed"],
  ["the signature", <SealScene key="d" />, /^An example\. The signature/, "Nothing changed"],
  ["the small ring", <SmallNetwork key="e" />, /^AI agents move/, undefined],
])("%s", (_name, scene, summary, result) => {
  it("is finished in the page that the server sends, with one summary", () => {
    render(scene);
    expect(screen.getAllByText(summary)).toHaveLength(1);
    if (result) {
      const element = screen.getAllByText(result)[0] as HTMLElement;
      expect(element.closest('[style*="opacity: 0;"]')).toBeNull();
    }
  });

  it("moves while it is in view, and stops out of view", async () => {
    await playScene(scene);
    // The finished picture may still fade out.
    await wait(1);
    const before = await picture();
    await wait(2);
    expect(await picture()).toBe(before);
    see(true);
    await wait(2);
    expect(await picture()).not.toBe(before);
    see(false);
    const away = await picture();
    await wait(3);
    expect(await picture()).toBe(away);
  });

  it("does not move for people who ask for less motion", async () => {
    await playScene(scene, true);
    const before = await picture();
    see(true);
    await wait(4);
    expect(await picture()).toBe(before);
  });
});
