import { type Browser, chromium } from "playwright-core";
import { afterAll, beforeAll, expect, inject, it } from "vitest";

let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" });
});

afterAll(async () => {
  await browser?.close();
});

it("renders the shared footer with a single animation and no explanatory copy or controls", async () => {
  const page = await browser.newPage({ baseURL: inject("baseUrl"), viewport: { width: 1440, height: 1000 } });
  try {
    await page.goto("/");
    const footer = page.getByRole("contentinfo");
    const groups = footer.getByRole("navigation");
    expect(await groups.evaluateAll((links) => links.map((link) => link.getAttribute("aria-label")))).toEqual([
      "Product",
      "For developers",
      "Support",
    ]);
    expect(await footer.getByRole("link", { name: "Contact" }).getAttribute("href")).toBe("mailto:support@xvois.com");
    const exchange = footer.getByRole("figure", { name: "Agent-to-agent quote" });
    const wordmark = await footer.getByTestId("footer-wordmark").boundingBox();
    const figure = await exchange.boundingBox();
    expect(figure!.x).toBeGreaterThan(wordmark!.x + wordmark!.width);
    expect(await footer.getByRole("button").count()).toBe(0);
    expect(await footer.innerText()).not.toContain("Real prices from your website");
    expect((await exchange.innerText()).split(/\s+/).join(" ").trim()).toBe("Your agent Platform agent");
    const animations = () =>
      exchange.evaluate((el) =>
        el.getAnimations({ subtree: true }).map((animation) => {
          const timing = animation.effect!.getComputedTiming();
          return { iterations: timing.iterations, duration: timing.duration };
        }),
      );
    expect(await animations()).toEqual([]);
    await exchange.scrollIntoViewIfNeeded();
    await expect.poll(animations).toEqual([{ iterations: 1, duration: 4_800 }]);

    const security = footer.getByRole("link", { name: "Report a security issue" });
    await security.click();
    expect(new URL(page.url()).pathname).toBe("/.well-known/security.txt");
    expect(await page.locator("body").textContent()).toContain("Contact: mailto:support@xvois.com");
  } finally {
    await page.close();
  }
});

it("places the quote illustration below the wordmark on narrow screens and honors reduced motion", async () => {
  const page = await browser.newPage({
    baseURL: inject("baseUrl"),
    viewport: { width: 320, height: 800 },
    reducedMotion: "reduce",
  });
  try {
    await page.goto("/search");
    const footer = page.getByRole("contentinfo");
    const exchange = footer.getByRole("figure", { name: "Agent-to-agent quote" });
    await exchange.scrollIntoViewIfNeeded();
    expect(await exchange.getByRole("button").count()).toBe(0);
    expect(await exchange.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
    const wordmark = await footer.getByTestId("footer-wordmark").boundingBox();
    const figure = await exchange.boundingBox();
    expect(figure!.y).toBeGreaterThan(wordmark!.y + wordmark!.height);
    expect(await footer.evaluate((el) => el.scrollWidth)).toBe(await footer.evaluate((el) => el.clientWidth));
    await footer.getByRole("link", { name: "Questions" }).click();
    await page.locator("#questions").waitFor();
    expect(new URL(page.url()).hash).toBe("#questions");
  } finally {
    await page.close();
  }
});
