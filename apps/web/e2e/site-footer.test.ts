import { type Browser, chromium } from "playwright-core";
import { afterAll, beforeAll, expect, inject, it } from "vitest";

let browser: Browser;
const networkName = "Buyer Agents and Seller Agents connected through XVOIS";

beforeAll(async () => {
  browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" });
});

afterAll(async () => {
  await browser?.close();
});

it("aligns the footer network with the wordmark and animates each connection while visible", async () => {
  const page = await browser.newPage({ baseURL: inject("baseUrl"), viewport: { width: 1440, height: 1000 } });
  try {
    await page.goto("/");
    const footer = page.getByRole("contentinfo");
    const groups = footer.getByRole("navigation");
    expect(await groups.evaluateAll((links) => links.map((link) => link.getAttribute("aria-label")))).toEqual([
      "Product",
      "For buyers",
      "For sellers",
      "Support",
    ]);
    expect(await footer.getByRole("link", { name: "XVOIS home" }).count()).toBe(0);
    expect(await groups.evaluateAll((links) => new Set(links.map((link) => link.getBoundingClientRect().top)).size)).toBe(1);
    expect(await footer.getByRole("link", { name: "Contact" }).getAttribute("href")).toBe("mailto:support@xvois.com");
    const exchange = footer.getByRole("figure", { name: networkName });
    const wordmark = await footer.getByTestId("footer-wordmark").boundingBox();
    const figure = await exchange.boundingBox();
    expect(figure!.x).toBeGreaterThan(wordmark!.x + wordmark!.width);
    const wordmarkCenter = wordmark!.y + wordmark!.height / 2;
    const opticalOffset = await exchange.evaluate((el) => Number.parseFloat(getComputedStyle(el).marginBlockEnd) / 2);
    expect(figure!.y + figure!.height / 2).toBeCloseTo(wordmarkCenter - opticalOffset, 0);
    expect(figure!.height / wordmark!.height).toBeGreaterThan(0.72);
    expect(figure!.height / wordmark!.height).toBeLessThan(0.8);
    expect(await footer.getByRole("button").count()).toBe(0);
    expect(await footer.innerText()).not.toContain("Real prices from your website");
    expect((await exchange.innerText()).trim()).toBe("");
    expect(await exchange.locator("svg.lucide").count()).toBe(6);
    expect(await exchange.locator("img").count()).toBe(1);
    expect(await exchange.locator('path[pathLength][d*="C"], path[pathLength][d*="Q"]').count()).toBe(6);
    const animations = () =>
      exchange.evaluate((el) =>
        el.getAnimations({ subtree: true }).map((animation) => {
          const timing = animation.effect!.getComputedTiming();
          return { iterations: timing.iterations, duration: timing.duration, delay: timing.delay ?? 0 };
        }),
      );
    expect(await animations()).toEqual([]);
    await exchange.scrollIntoViewIfNeeded();
    await expect.poll(animations).toHaveLength(7);
    const active = await animations();
    expect(active.map(({ delay }) => delay).sort((a, b) => a - b)).toEqual([0, 0, 900, 2400, 3300, 4800, 5700]);
    expect(active.every(({ iterations, duration }) => iterations === Infinity && duration === 7200)).toBe(true);
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect.poll(animations).toEqual([]);

    const security = footer.getByRole("link", { name: "Report a security issue" });
    await security.click();
    expect(new URL(page.url()).pathname).toBe("/.well-known/security.txt");
    expect(await page.locator("body").textContent()).toContain("Contact: mailto:support@xvois.com");
  } finally {
    await page.close();
  }
});

it("places the network below the wordmark on narrow screens and honors reduced motion", async () => {
  const page = await browser.newPage({
    baseURL: inject("baseUrl"),
    viewport: { width: 320, height: 800 },
    reducedMotion: "reduce",
  });
  try {
    await page.goto("/privacy");
    const footer = page.getByRole("contentinfo");
    const exchange = footer.getByRole("figure", { name: networkName });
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

it("links to up-to-date seller, developer, and support content", async () => {
  const page = await browser.newPage({ baseURL: inject("baseUrl") });
  const footer = page.getByRole("contentinfo");
  const open = async (name: string) => {
    await page.goto("/");
    await footer.getByRole("link", { name, exact: true }).click();
  };
  try {
    await open("Create a Seller Agent");
    await page.getByRole("heading", { name: "Make an agent from your website", exact: true }).waitFor();
    await page.getByText(/verify your domain and approve what the agent can tell buyers/).waitFor();

    await open("Seller directory");
    await page.getByRole("heading", { name: "Seller directory", exact: true }).waitFor();
    expect(await page.getByRole("main").getByRole("link", { name: "Search with a budget" }).getAttribute("href")).toBe("/vois");

    await open("Your Seller Agents");
    await page.waitForURL("**/signin?**");

    await open("Full buyer setup");
    await page.waitForURL("**/developers/buyer-setup");
    const buyerGuide = page.getByRole("main");
    await buyerGuide.getByRole("heading", { level: 1, name: "Full buyer setup" }).waitFor();
    await buyerGuide.getByRole("link", { name: "Open Vois" }).waitFor();
    await buyerGuide.getByRole("button", { name: "Copy: XVOIS MCP server URL" }).waitFor();
    expect(await buyerGuide.locator("code").first().innerText()).toContain("/mcp/sellers");
    await buyerGuide.getByRole("link", { name: "Request checkout access" }).waitFor();
    expect(await footer.getByRole("navigation", { name: "For buyers" }).getByRole("link", { name: "Full seller setup" }).count()).toBe(0);
    expect(await footer.getByRole("navigation", { name: "For sellers" }).getByRole("link", { name: "Full buyer setup" }).count()).toBe(0);

    await open("Buyer Agent API reference");
    await page.getByRole("heading", { name: "Connect the seller tools" }).waitFor();
    expect(await page.getByRole("link", { name: "support@xvois.com", exact: true }).getAttribute("href")).toBe("mailto:support@xvois.com");
    await footer.getByRole("link", { name: "Agent files", exact: true }).click();
    await page.waitForURL("**/developers#files");
    const agentFiles = await page.getByRole("main").getByRole("link", { name: "Agent manifest", exact: true }).getAttribute("href");
    const manifest = await (await page.request.get(agentFiles ?? "")).json();
    expect(manifest.networks[0].description).toContain("Vois");
    expect(manifest.actions.agentTools).toContain("request_quote");

    await open("UCP checkout guide");
    await page.waitForURL("**/developers/ucp");
    const guide = page.getByRole("main");
    await guide.getByRole("heading", { level: 1, name: "Connect a seller checkout with UCP" }).waitFor();
    const profile = JSON.parse(await guide.locator("pre").first().innerText());
    expect(profile.ucp.services["dev.ucp.shopping"][0].endpoint).toBe("[the-website-url]/[ucp-base-path]");
    expect(profile.ucp.capabilities["dev.ucp.shopping.checkout"][0].version).toBe(profile.ucp.version);
    expect(await guide.innerText()).not.toMatch(/merchant\.example/i);
    await guide.getByRole("link", { name: "Validate in staging", exact: true }).click();
    await page.waitForURL("**/developers/ucp#validate");
    await guide.getByRole("heading", { name: "Validate the integration in staging" }).waitFor();
    await page.setViewportSize({ width: 360, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

    await open("Full seller setup");
    await page.waitForURL("**/developers/seller-setup");
    await page.getByRole("heading", { level: 1, name: "Full seller setup" }).waitFor();
    for (const path of [
      "/.well-known/xvois-domain-verification.txt",
      "/.well-known/agent-card.json",
      "/.well-known/jwks.json",
      "/.well-known/ucp",
    ]) {
      await guide.getByRole("link", { name: path, exact: true }).waitFor();
    }
    await guide.getByRole("link", { name: "Agent Card", exact: true }).click();
    await page.waitForURL("**/developers/seller-setup#agent-card");
    const card = JSON.parse(await guide.getByRole("region", { name: "Publish the A2A Agent Card" }).locator("pre").innerText());
    expect(card.supportedInterfaces).toEqual([{ url: "[a2a-endpoint]", protocolBinding: "JSONRPC", protocolVersion: "1.0" }]);
    expect(await guide.innerText()).not.toMatch(/merchant\.example/i);
    expect(await guide.getByRole("link", { name: "UCP checkout guide" }).getAttribute("href")).toBe("/developers/ucp");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

    await open("Questions");
    await page.getByText("How do I compare offers as a buyer?").click();
    await page.getByText(/Ask a follow-up in the same chat/).waitFor();

    await open("Privacy");
    await page.getByText("Chat with Vois", { exact: true }).waitFor();
    expect(await page.getByRole("link", { name: "support@xvois.com", exact: true }).getAttribute("href")).toBe("mailto:support@xvois.com");
  } finally {
    await page.close();
  }
});

it("shows the essential guide content first and provides working section links on mobile and desktop", async () => {
  const page = await browser.newPage({ baseURL: inject("baseUrl"), viewport: { width: 360, height: 800 } });
  try {
    for (const width of [360, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      for (const path of ["/developers/buyer-setup", "/developers/seller-setup", "/developers", "/developers/ucp", "/privacy"]) {
        await page.goto(path);
        const main = page.getByRole("main");
        const heading = main.getByRole("heading", { level: 1 });
        expect(await heading.count()).toBe(1);
        const summary = main.getByRole("heading", { name: path === "/privacy" ? "At a glance" : "Quick start", exact: true });
        expect((await summary.boundingBox())!.y).toBeLessThan(650);
        const links = main.getByRole("navigation", { name: "On this page" }).getByRole("link");
        const targets = await links.evaluateAll((items) =>
          items.map((item) => Boolean(document.getElementById(new URL((item as HTMLAnchorElement).href).hash.slice(1)))),
        );
        expect(targets.length).toBeGreaterThan(2);
        expect(targets.every(Boolean)).toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(
          0,
        );
      }
    }
  } finally {
    await page.close();
  }
});
