import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

let browser: Browser;
let page: Page;
const problems: string[] = [];
const sent: string[] = [];

/** `XVOIS_E2E_SHOTS` keeps a picture of each step to look at. */
async function shot(name: string): Promise<void> {
  const shots = process.env.XVOIS_E2E_SHOTS;
  if (shots) await page.screenshot({ path: join(shots, `demo-${name}.png`), fullPage: true });
}

beforeAll(async () => {
  browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" });
  page = await browser.newPage({ baseURL: inject("baseUrl"), viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(8_000);
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  page.on("request", (request) => request.method() !== "GET" && sent.push(request.url()));
});
afterAll(async () => {
  await browser?.close();
});

describe("the example deal in a real browser", () => {
  it("goes from the first price to a signed agreement, played from both sides", async () => {
    await page.goto("/demo/deal?quantity=50&payment=yearly");
    await page.getByText("USD 10,200.00", { exact: true }).waitFor();
    await page.getByText(/Your browser checked the signature/).waitFor();
    await shot("price");

    await page.getByRole("button", { name: "Change the price in secret" }).click();
    await page.getByText(/does not match this price/).waitFor();
    expect(await page.getByRole("button", { name: "Agree to this price" }).count()).toBe(0);
    await shot("tampered");
    await page.getByRole("button", { name: "Put the real price back" }).click();

    await page.getByLabel(/Your price for one user/).fill("16");
    await page.getByRole("button", { name: "Ask the seller" }).click();
    await page.getByRole("button", { name: "Answer as the seller" }).click();
    await page.getByLabel("Discount in percent").fill("18");
    await shot("seller");
    await page.getByRole("button", { name: "Offer this price" }).click();
    await page.getByRole("button", { name: "See it as the buyer" }).click();
    await page.getByText("USD 9,840.00", { exact: true }).waitFor();
    await page.getByText(/Your browser checked the signature/).waitFor();
    await page.getByRole("button", { name: "Agree to this price" }).click();
    await page.getByText("You agreed to this price.").waitFor();
    await shot("agreed");
    expect(problems).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("fits a phone", async () => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto("/demo/deal");
    for (const role of ["Seller", "Buyer"]) {
      await page.getByText(role, { exact: true }).first().click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), role).toBeLessThanOrEqual(0);
      await shot(`phone-${role}`);
    }
  });
});
