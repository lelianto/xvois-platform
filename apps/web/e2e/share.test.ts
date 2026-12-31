import { type Browser, chromium } from "playwright-core";
import { afterAll, beforeAll, expect, inject, it } from "vitest";

/** What chats get for a link, from the production build. */
const baseUrl = inject("baseUrl");
const AGENT = "/agents/acmemail.example";
const PAGES = [
  ...[
    "/",
    "/search?q=payroll",
    "/vois?q=payroll",
    "/quote-desk",
    "/developers",
    "/privacy",
    "/signin",
    "/account",
    "/sites",
    "/sites/new",
    "/sites/acmemail.example",
  ],
  ...["/oauth/authorize", "/checkout/return", AGENT, `${AGENT}/quote`],
];

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" });
});
afterAll(() => browser?.close());

async function linkTo(path: string, userAgent: string) {
  const html = await (await fetch(baseUrl + path, { headers: { "user-agent": userAgent } })).text();
  const head = html.slice(0, html.indexOf("</head>"));
  const tag = (name: string) => new RegExp(`<meta (?:name|property)="${name}" content="([^"]*)"`).exec(head)?.[1]?.replaceAll("&amp;", "&");
  const picture = new URL(tag("og:image") ?? "missing:");
  const answer = await fetch(baseUrl + picture.pathname + picture.search);
  return { tag, picture, status: answer.status, type: answer.headers.get("content-type"), size: (await answer.arrayBuffer()).byteLength };
}

it("gives every page a title, words and a picture of its own", async () => {
  const titles = new Set<string>();
  for (const path of PAGES) {
    const { tag, status, type, size } = await linkTo(path, "WhatsApp/2.23.20.0");
    for (const name of ["og:title", "og:description", "og:image:alt", "twitter:title", "twitter:image"]) {
      expect(tag(name), `${path} ${name}`).toBeTruthy();
    }
    expect(tag("twitter:card"), path).toBe("summary_large_image");
    expect([status, type], path).toEqual([200, "image/png"]);
    expect(size, path).toBeLessThan(300_000);
    titles.add(tag("og:title") ?? "");
  }
  expect(titles.size).toBeGreaterThanOrEqual(PAGES.length - 2);
}, 60_000);

it("moves in Slack", async () => {
  const { status, type } = await linkTo(AGENT, "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)");
  expect([status, type]).toEqual([200, "image/gif"]);
}, 30_000);

it("can be seen by the owner under the rules of our own pages", async () => {
  const page = await browser.newPage({ baseURL: baseUrl });
  await page.goto(AGENT);
  const width = (kind: string) =>
    page.evaluate(async (address) => {
      const picture = new Image();
      picture.src = address;
      await picture.decode();
      return picture.naturalWidth;
    }, `${AGENT}/preview.${kind}`);
  expect([await width("png"), await width("gif")]).toEqual([1200, 800]);
  await page.close();
}, 30_000);

it("keeps the search and the chosen offer in the address, so a copied link opens the same", async () => {
  const page = await browser.newPage({ baseURL: baseUrl });
  await page.goto("/search");
  await page.getByLabel("What do you need?").fill("payroll & tax");
  await page.getByRole("button", { name: "Send message" }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("q")).toBe("payroll & tax");
  await page.goto(page.url());
  expect(await page.getByLabel("What do you need?").inputValue()).toBe("payroll & tax");

  await page.goto(`${AGENT}/quote`);
  const other = page.locator('button[aria-pressed="false"]').first();
  const id = await other.getAttribute("data-testid");
  await other.click();
  await expect.poll(() => new URL(page.url()).searchParams.get("offer")).toBeTruthy();
  await page.goto(page.url());
  expect(await page.getByTestId(id ?? "").getAttribute("aria-pressed")).toBe("true");
  await page.close();
}, 30_000);
