import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyQuote } from "@xvois/trust";
import { chromium } from "playwright-core";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import type { OfferComparisonResult } from "../lib/offer-comparison";
import { createTestKey, keyFile, TEST_KEY_ID, writeSellerFixture } from "../test/seller-fixture";
import { startSite, type SiteServer } from "./site-server";

const masterKey = Buffer.alloc(32, 42).toString("base64");
const key = createTestKey();
const root = process.cwd();
const domains = ["acmemail.example", "two-mail.example", "down-mail.example"];
const descriptions = {
  offer_start: "1000 email sends",
  offer_grow: "4000 email sends",
  offer_scale: "8000 email sends",
};
const pilot = JSON.stringify(
  domains.map((domain) => ({
    domain,
    offers: Object.entries(descriptions).map(([offerId, description]) => ({
      offerId,
      description,
      emailsPerPack: Number(description.split(" ")[0]),
      maxPacks: 2,
    })),
  })),
);

async function sellerKeys(url: string, domain: string) {
  const published = await (await fetch(`${url}/agents/${domain}/keys.json`)).json();
  return published as { domain: string; keys: Array<{ keyId: string; publicKey: string }> };
}

let fixture: string;
let site: SiteServer;

describe("the default-off offer comparison pilot", () => {
  it("keeps the routes unavailable without an explicitly configured pilot", async () => {
    const url = inject("baseUrl");
    expect((await fetch(`${url}/compare`)).status).toBe(404);
    expect((await fetch(`${url}/api/offer-comparison`, { method: "POST" })).status).toBe(404);
  });
});

describe("comparing published sellers in Chrome", () => {
  beforeAll(async () => {
    fixture = await mkdtemp(join(tmpdir(), "xvois-comparison-"));
    const at = Date.now();
    for (const [index, domain] of domains.slice(0, 2).entries()) {
      await writeSellerFixture(
        join(fixture, domain),
        at,
        (offer) => {
          const description = descriptions[offer.id as keyof typeof descriptions];
          if (!description) return offer;
          const amount = offer.id === "offer_start" ? (index === 0 ? 900 : 800) : offer.id === "offer_grow" ? 2_400 : 1_000;
          return {
            ...offer,
            description,
            price: {
              ...offer.price,
              billingUnit: "once",
              amount: { amount, currency: "USD" },
              tax: offer.id === "offer_scale" ? { treatment: "unknown" } : { treatment: "excluded", ratePercent: 10 },
              fees: [],
            },
          };
        },
        domain,
      );
    }
    await writeSellerFixture(join(fixture, "unlisted.example"), at, undefined, "unlisted.example");
    site = await startSite({
      root,
      host: "127.0.0.1",
      env: () => ({
        XVOIS_QUOTE_KEY_DOMAIN: domains[0]!,
        XVOIS_QUOTE_SIGNING_KEY: key.privateKey,
        XVOIS_QUOTE_KEY_ID: TEST_KEY_ID,
        XVOIS_SELLER_MASTER_KEY: masterKey,
        XVOIS_SELLERS_DIR: fixture,
        XVOIS_OFFER_COMPARISON_PILOT: pilot,
      }),
    });
  });

  afterAll(async () => {
    await site?.stop();
    if (fixture) await rm(fixture, { recursive: true, force: true });
  });

  it("finds AcmeMail for a transactional email request in Indonesian and verifies its quote", async () => {
    const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" });
    try {
      const page = await browser.newPage({ baseURL: inject("baseUrl"), viewport: { width: 390, height: 800 } });
      page.setDefaultTimeout(10_000);
      await page.route("https://acmemail.example/.well-known/xvois-keys.json", (route) =>
        route.fulfill({ json: keyFile(inject("sellerKey")), headers: { "Access-Control-Allow-Origin": "*" } }),
      );
      // The test server signs with its own key, which the real website of the seller does not list.
      await page.route("**/api/quotes/key?seller=acmemail.example", (route) =>
        route.fulfill({ json: { keyId: TEST_KEY_ID, from: "seller", publicKey: inject("sellerKey") } }),
      );
      await page.goto("/");
      const searchPage = page.waitForResponse((entry) => entry.url().endsWith("/search") && entry.request().isNavigationRequest());
      await page.getByRole("link", { name: "Search with a budget" }).click();
      expect((await searchPage).headers()["permissions-policy"]).toContain("microphone=(self)");
      await page.waitForURL("**/search");
      await page.getByLabel("What do you need?").fill("layanan email transaksional dengan anggaran Rp150.000");
      const response = page.waitForResponse((entry) => entry.url().endsWith("/api/search"));
      await page.getByRole("button", { name: "Search", exact: true }).click();
      const output = await response;
      expect(output.ok(), await output.text()).toBe(true);
      await page.getByRole("heading", { name: "1 seller found" }).waitFor();
      const listed = page.getByRole("region", { name: "Listed prices within your limit" });
      await listed.getByText(/^IDR 99,000/).waitFor();
      expect(await listed.getByText(/IDR 349,000|IDR 679,000/).count()).toBe(0);
      // The flow that the home page shows: every offer in the budget is signed, checked here, and the best one leads on.
      const prices = page.getByRole("region", { name: "Signed prices" });
      await prices.getByText("Best fit", { exact: true }).waitFor();
      await prices.getByText("Verified", { exact: true }).waitFor();
      expect(await prices.getByText("Rp99.000", { exact: true }).count()).toBe(2);
      expect(await prices.getByRole("link", { name: "Continue with AcmeMail" }).getAttribute("href")).toBe(
        "/agents/acmemail.example/quote?offer=offer_start",
      );
      const link = listed.getByRole("link", { name: /Get a signed quote for/ });
      expect(await link.getAttribute("href")).toBe("/agents/acmemail.example/quote?offer=offer_start");
      await link.click();
      await page.getByRole("heading", { name: "Get a signed quote", exact: true }).waitFor();
      await page.getByTestId("get-quote").click();
      await page.getByTestId("quote-status").getByText("Verified", { exact: true }).waitFor();
      expect(await page.getByTestId("quote-total").textContent()).toBe("Rp99.000");
      expect(await page.locator("body").evaluate((body) => body.scrollWidth <= innerWidth)).toBe(true);
    } finally {
      await browser.close();
    }
  });

  it("ranks verified totals within budget, separates estimates, and shows partial coverage", async () => {
    const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" });
    try {
      const page = await browser.newPage({ baseURL: site.url, viewport: { width: 390, height: 800 } });
      for (const domain of domains.slice(0, 2)) {
        await page.route(`https://${domain}/.well-known/xvois-keys.json`, async (route) =>
          route.fulfill({ json: await sellerKeys(site.url, domain), headers: { "Access-Control-Allow-Origin": "*" } }),
        );
      }
      await page.goto("/");
      await page.getByRole("link", { name: "Compare email sending offers" }).click();
      await page.waitForURL("**/compare");
      await page.getByLabel("Emails needed").fill("1201");
      await page.getByLabel("Maximum total").fill("26.00");
      const response = page.waitForResponse((entry) => entry.url().endsWith("/api/offer-comparison"));
      await page.getByRole("button", { name: "Compare offers" }).click();
      const output = await response;
      expect(output.ok()).toBe(true);
      const result = (await output.json()) as OfferComparisonResult;
      expect(result.firm.map(({ domain, quote }) => [domain, quote.totals.total.amount])).toEqual([
        ["two-mail.example", 1760],
        ["acmemail.example", 1980],
      ]);
      expect(result.coverage).toEqual({ sellers: 3, checked: 2, timedOut: 0, unavailable: 1 });
      await page.getByTestId("comparison-firm").getByText("USD 17.60").waitFor();
      await page
        .getByTestId("comparison-estimates")
        .getByText(/estimated/i)
        .first()
        .waitFor();
      expect(await page.getByTestId("comparison-coverage").textContent()).toContain("1 unavailable");
      expect(await page.locator("body").evaluate((body) => body.scrollWidth <= innerWidth)).toBe(true);
      for (const { domain, quote } of result.firm) {
        const { keys } = await (await page.request.get(`/agents/${domain}/keys.json`)).json();
        const publicKey = keys.find(({ keyId }: { keyId: string }) => keyId === quote.signature.keyId).publicKey;
        expect(verifyQuote(quote, { publicKey, expected: { domain } }).valid).toBe(true);
      }

      const keyUrl = "https://two-mail.example/.well-known/xvois-keys.json";
      const published = await sellerKeys(site.url, "two-mail.example");
      for (const keys of [published.keys.map((entry) => ({ ...entry, publicKey: key.publicKey })), []]) {
        await page.route(keyUrl, async (route) =>
          route.fulfill({ json: { ...published, keys }, headers: { "Access-Control-Allow-Origin": "*" } }),
        );
        await page.getByRole("button", { name: "Compare offers" }).click();
        await page.getByText("The browser could not verify 2 quotes with the sellers’ published keys.").waitFor();
        expect(await page.getByTestId("comparison-firm").getByText("USD 17.60").count()).toBe(0);
        await page.getByTestId("comparison-firm").getByText("USD 19.80").waitFor();
      }
    } finally {
      await browser.close();
    }
  });

  it("explains unconfirmed results and rejects malformed comparisons", async () => {
    const send = (body: object) =>
      fetch(`${site.url}/api/offer-comparison`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    const input = { emails: 1, period: "once", currency: "USD", maxTotal: 10 };
    const response = await send(input);
    expect(response.ok).toBe(true);
    expect(await response.json()).toEqual({
      firm: [],
      estimates: [],
      coverage: { sellers: 3, checked: 2, timedOut: 0, unavailable: 1 },
    });
    expect((await send({ ...input, maxTotal: -1 })).status).toBe(400);
    expect((await send({ ...input, currency: "USD", sellers: ["unlisted.example"] })).status).toBe(400);
  });

  it("uses keyboard-accessible billing and currency choices and validates fields before searching", async () => {
    const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" });
    try {
      const page = await browser.newPage({ baseURL: site.url });
      const searches: string[] = [];
      page.on("request", (request) => {
        if (request.url().endsWith("/api/offer-comparison")) searches.push(request.url());
      });
      await page.goto("/compare");
      await page.getByRole("button", { name: "Compare offers" }).click();
      const emails = page.getByLabel("Emails needed");
      await page.getByText("Enter a whole number from 1 to 100,000,000.").waitFor();
      expect(await emails.evaluate((input) => input === document.activeElement)).toBe(true);
      await emails.fill("1200");
      await page.getByRole("radio", { name: "One-time purchase" }).focus();
      await page.keyboard.press("ArrowRight");
      expect(await page.getByRole("radio", { name: "Monthly" }).isChecked()).toBe(true);
      await page.getByRole("radio", { name: "USD" }).focus();
      await page.keyboard.press("ArrowRight");
      expect(await page.getByRole("radio", { name: "IDR" }).isChecked()).toBe(true);
      const total = page.getByLabel("Maximum total");
      await total.fill("26.50");
      await page.getByRole("button", { name: "Compare offers" }).click();
      await page.getByText("Enter a positive maximum total with the correct decimal places for the currency.").waitFor();
      expect(await total.evaluate((input) => input === document.activeElement)).toBe(true);
      expect(searches).toEqual([]);
    } finally {
      await browser.close();
    }
  });
});
