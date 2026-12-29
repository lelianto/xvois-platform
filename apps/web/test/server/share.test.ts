import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicAgent } from "@/components/sites/agent-view";
import { agentCard, agentPicture, agentSummary, pagePicture, pictureKindFor, shareAgent, sharePage } from "@/lib/server/share";
import { linesOf } from "@/lib/server/share-picture";

const found = vi.hoisted(() => ({ agent: vi.fn(), userAgent: "WhatsApp/2.23" }));
vi.mock("@/lib/server/public-agent", () => ({ findAgent: found.agent }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": found.userAgent }) }));

const NOW = new Date("2026-12-28T08:00:00.000Z");
const agent = (change: Partial<PublicAgent> = {}): PublicAgent => ({
  domain: "harbor.example",
  name: "Harbor Hotel",
  canQuote: true,
  facts: [],
  pages: [{ url: "https://harbor.example/", title: "Home" }],
  offers: [
    { id: "ask", title: "Wedding", price: "price on request" },
    { id: "sea", title: "Sea room", price: "USD 80.00 per night (tax is added; cleaning fee may be added)" },
    { id: "land", title: "Land room", price: "from USD 60.00 per night" },
  ],
  ...change,
});

beforeEach(() => {
  found.agent.mockReset().mockResolvedValue(agent());
  found.userAgent = "WhatsApp/2.23";
});

describe("the words of a link", () => {
  it("answers with a price first, and names every cost that may be added", () => {
    expect(agentCard(agent(), undefined, NOW)).toEqual({
      name: "Harbor Hotel",
      detail: "harbor.example",
      date: "28 December 2026",
      answers: [
        { question: "How much is Sea room?", answer: "USD 80.00", note: "per night, tax is added; cleaning fee may be added" },
        { question: "How much is Land room?", answer: "From USD 60.00", note: "per night" },
        { question: "How much is Wedding?", answer: "Price on request" },
      ],
    });
    expect(agentCard(agent(), "land", NOW).answers[0]?.question).toBe("How much is Land room?");
  });

  it("works without prices, and with letters that the fonts do not have", () => {
    expect(agentCard(agent({ offers: [] })).answers).toEqual([
      { question: "What do you offer?", answer: "Ask the agent", note: "It answers from 1 page that the owner approved" },
    ]);
    const offers = [{ id: "a", title: "部屋", price: "JPY 8,000 (清掃 may be added)" }];
    const other = agentCard(agent({ name: "海の宿", offers }));
    expect(other).toMatchObject({
      name: "harbor.example",
      answers: [{ question: "What does it cost?", note: "other costs may be added" }],
    });
    expect(other.detail).toBeUndefined();
  });

  it("puts only whole prices in the description", () => {
    const text = agentSummary(agent());
    expect(text).toContain("Sea room: USD 80.00 per night (tax is added; cleaning fee may be added).");
    expect(text.length).toBeLessThanOrEqual(200);
    const long = agent({ offers: [{ id: "a", title: "x".repeat(300), price: "USD 1.00" }] });
    expect(agentSummary(long)).toMatch(/^Ask the agent of harbor\.example/);
  });
});

describe("the tags of a link", () => {
  const shared = { title: "Ask Harbor", description: "Prices.", path: "/agents/harbor.example" };
  const picture = async () => {
    const { openGraph, twitter } = await shareAgent(agent(), shared);
    return { image: [openGraph?.images].flat()[0] as { url: string; alt: string; width: number }, openGraph, twitter };
  };

  it("has a title, a description, an address and a picture with words for people who do not see it", async () => {
    const { image, openGraph, twitter } = await picture();
    expect(openGraph).toMatchObject({ title: "Ask Harbor", description: "Prices.", url: "/agents/harbor.example", siteName: "XVOIS" });
    expect(twitter).toMatchObject({ card: "summary_large_image", title: "Ask Harbor" });
    expect(image.url).toMatch(/^\/agents\/harbor\.example\/preview\.png\?v=[0-9a-f]{12}$/);
    expect(image.alt).toContain("How much is Sea room? USD 80.00, per night");
  });

  it("gives another address to other prices, so a chat does not keep the old picture", async () => {
    const before = (await picture()).image.url;
    const { openGraph } = await shareAgent(agent({ offers: [{ id: "sea", title: "Sea room", price: "USD 90.00 per night" }] }), shared);
    expect(([openGraph?.images].flat()[0] as { url: string }).url).not.toBe(before);
  });

  it("moves only where that works", async () => {
    expect(pictureKindFor("Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)")).toBe("gif");
    expect(pictureKindFor("Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)")).toBe("gif");
    const still = ["WhatsApp/2.23", "Twitterbot/1.0", "facebookexternalhit/1.1", "TelegramBot (like TwitterBot)", "SkypeUriPreview", null];
    for (const name of still) expect(pictureKindFor(name), String(name)).toBe("png");
    found.userAgent = "Slackbot-LinkExpanding 1.0";
    expect((await picture()).image).toMatchObject({ width: 800, type: "image/gif" });
  });

  it("keeps the offer of the link only when the agent has it", async () => {
    const url = async (id: string) => {
      const { openGraph } = await shareAgent(agent(), shared, id);
      return ([openGraph?.images].flat()[0] as { url: string }).url;
    };
    expect(await url("land")).toContain("?offer=land&v=");
    expect(await url("made-up")).not.toContain("offer");
  });

  it("leaves out the address where it holds a secret", async () => {
    const { openGraph, alternates } = await sharePage("deal", { title: "Your price", description: "Open it." });
    expect(openGraph).not.toHaveProperty("url");
    expect(alternates).toBeUndefined();
  });

  it("is on every page", () => {
    const app = resolve(process.cwd(), "apps/web/app");
    const pages = readdirSync(app, { recursive: true, encoding: "utf8" }).filter((name) => /(^|[\\/])page\.tsx$/.test(name));
    expect(pages.length).toBeGreaterThan(15);
    for (const name of pages) {
      const source = readFileSync(resolve(app, name), "utf8");
      if (/^\s*redirect\(/m.test(source) && !source.includes("title:")) continue;
      expect(source, name).toMatch(/\b(sharePage|shareHome|shareAgent)\(/);
      expect(source, name).toContain("description:");
    }
  });
});

describe("the pictures", () => {
  it("breaks a question into two even lines and drops no word", () => {
    expect(linesOf("How much is it?")).toEqual(["How much is it?"]);
    expect(linesOf("How much is Team plan?")).toEqual(["How much is", "Team plan?"]);
    expect(linesOf("How much is Garden suite with breakfast?")).toEqual(["How much is Garden", "suite with breakfast?"]);
    expect(linesOf("Donaudampfschifffahrt")).toEqual(["Donaudampfschifffahrt"]);
  });

  const get = (kind: "png" | "gif", query = "") => agentPicture(new Request(`https://xvois.com/x${query}`), "harbor.example", kind);

  it("draws a still picture that every chat accepts", async () => {
    const response = await get("png");
    expect(response.headers.get("content-type")).toBe("image/png");
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(await sharp(bytes).metadata()).toMatchObject({ format: "png", width: 1200, height: 630 });
    // WhatsApp shows nothing above 600 KB, and some reports say 300.
    expect(bytes.length).toBeLessThan(300_000);
  });

  it("draws a moving one that starts and ends complete, and stops", async () => {
    const bytes = Buffer.from(await (await get("gif")).arrayBuffer());
    const data = await sharp(bytes, { pages: -1 }).metadata();
    expect(data).toMatchObject({ format: "gif", width: 800, pageHeight: 420, loop: 3 });
    expect(bytes.length).toBeLessThan(2_000_000);
    const frame = (page: number) => sharp(bytes, { page }).removeAlpha().raw().toBuffer();
    const [first, middle, end] = [await frame(0), await frame(8), await frame((data.pages ?? 1) - 1)];
    // Each frame of a GIF picks its own few colours, so the same picture can differ a little.
    const changed = (other: Buffer) => first.filter((value, index) => Math.abs(value - (other[index] ?? 0)) > 40).length / first.length;
    expect(changed(end)).toBeLessThan(0.001);
    expect(changed(middle)).toBeGreaterThan(0.01);
  });

  it("has nothing for an unknown agent or page", async () => {
    found.agent.mockResolvedValue(undefined);
    expect((await get("png")).status).toBe(404);
    for (const file of ["nothing.png", "constructor.png", "home.svg", "../home.png"]) {
      expect((await pagePicture(file)).status, file).toBe(404);
    }
    expect((await pagePicture("search.png")).status).toBe(200);
  });
});
