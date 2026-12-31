import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { offerSchema } from "@xvois/compiler";
import { hashQuoteRequest, offerFingerprint, quoteSchema, verifyQuote } from "@xvois/trust";
import { chromium } from "playwright-core";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { z } from "zod";
import type { OfferComparisonResult } from "../lib/offer-comparison";
import { findQuotePublicKey } from "../lib/quote-jwks";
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
  return published as { keys: Array<{ kid: string; x: string }> };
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

  it("lets an independent buyer agent discover sellers over MCP and compare verified A2A quotes", async () => {
    const read = async (url: string) => {
      const response = await fetch(url);
      expect(response.status, url).toBe(200);
      return response.json() as Promise<unknown>;
    };
    const rpc = async (url: string, method: string, params: object, headers: Record<string, string>) => {
      const id = crypto.randomUUID();
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      });
      expect(response.status, method).toBe(200);
      return z.object({ id: z.literal(id), result: z.unknown().optional(), error: z.unknown().optional() }).parse(await response.json());
    };
    const card = z
      .object({ remotes: z.array(z.object({ url: z.url(), type: z.string() })) })
      .parse(await read(`${site.url}/.well-known/mcp/server-card.json`));
    const remote = card.remotes.find(({ type }) => type === "streamable-http")?.url;
    expect(remote).toBeDefined();
    const mcpHeaders = { accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" };
    expect(
      (
        await rpc(
          remote!,
          "initialize",
          { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "Buyer Agent", version: "1" } },
          mcpHeaders,
        )
      ).result,
    ).toMatchObject({ protocolVersion: "2025-06-18" });
    const found = await rpc(remote!, "tools/call", { name: "find_sellers", arguments: { query: "email sends" } }, mcpHeaders);
    const { structuredContent } = z
      .object({
        structuredContent: z.object({
          sellers: z.array(z.object({ domain: z.string(), agentCard: z.url(), keys: z.url() })),
        }),
      })
      .parse(found.result);
    const sellers = structuredContent.sellers.filter(({ domain }) => domains.slice(0, 2).includes(domain));
    expect(sellers).toHaveLength(2);
    const quotes = await Promise.all(
      sellers.map(async (seller) => {
        const agent = z
          .object({
            supportedInterfaces: z.array(z.object({ url: z.url(), protocolBinding: z.string(), protocolVersion: z.string() })),
            skills: z.array(z.object({ id: z.string() })),
          })
          .parse(await read(seller.agentCard));
        expect(agent.skills.map(({ id }) => id)).toEqual(expect.arrayContaining(["search_offers", "request_quote"]));
        expect(agent.skills.map(({ id }) => id)).not.toContain("place_order");
        const endpoint = agent.supportedInterfaces.find(
          ({ protocolBinding, protocolVersion }) => protocolBinding === "JSONRPC" && protocolVersion === "1.0",
        )?.url;
        expect(endpoint).toBeDefined();
        const send = (data: object) =>
          rpc(
            endpoint!,
            "SendMessage",
            { message: { messageId: crypto.randomUUID(), role: "ROLE_USER", parts: [{ data }] } },
            { "a2a-version": "1.0" },
          );
        const dataFrom = async (request: object) => {
          const { error, result } = await send(request);
          expect(error).toBeUndefined();
          return z
            .object({ message: z.object({ parts: z.array(z.object({ data: z.unknown().optional() })) }) })
            .parse(result)
            .message.parts.find(({ data }) => data !== undefined)?.data;
        };
        expect((await send({ action: "place_order" })).error).toMatchObject({
          code: -32602,
          message: expect.stringContaining("place_order"),
        });
        const { offers } = z
          .object({ offers: z.array(offerSchema) })
          .parse(await dataFrom({ action: "search_offers", query: "1000 email sends", billingUnit: "once", currency: "USD" }));
        expect(offers).toHaveLength(1);
        const [offer] = offers;
        const request = { quantity: 2 };
        const { quote } = z.object({ quote: quoteSchema }).parse(await dataFrom({ action: "request_quote", offerId: offer!.id, request }));
        const publicKey = findQuotePublicKey(await read(seller.keys), quote.signature.keyId);
        expect(publicKey).toBeDefined();
        expect(
          verifyQuote(quote, {
            publicKey: publicKey!,
            expected: {
              domain: seller.domain,
              offerId: offer!.id,
              revision: offer!.revision,
              fingerprint: offerFingerprint(offer!),
              requestHash: hashQuoteRequest(request),
            },
          }).valid,
        ).toBe(true);
        expect(quote).toMatchObject({
          merchant: { verified: true },
          priceBasis: "firm",
          lineItems: expect.arrayContaining([expect.objectContaining({ kind: "item", billingUnit: "once", quantity: 2 })]),
          totals: { total: { currency: "USD" } },
        });
        return { seller: seller.domain, total: quote.totals.total.amount };
      }),
    );
    expect(quotes.sort((a, b) => a.total - b.total)).toEqual([
      { seller: "two-mail.example", total: 1760 },
      { seller: "acmemail.example", total: 1980 },
    ]);
  });

  it("finds AcmeMail from the homepage and verifies the selected offer", async () => {
    const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" });
    try {
      const page = await browser.newPage({ baseURL: inject("baseUrl"), viewport: { width: 390, height: 800 } });
      page.setDefaultTimeout(10_000);
      await page.route("https://acmemail.example/.well-known/jwks.json", (route) =>
        route.fulfill({ json: keyFile(inject("sellerKey")), headers: { "Access-Control-Allow-Origin": "*" } }),
      );
      // The test server signs with its own key, which the real website of the seller does not list.
      await page.route("**/api/quotes/key?seller=acmemail.example", (route) =>
        route.fulfill({ json: { keyId: TEST_KEY_ID, from: "seller", publicKey: inject("sellerKey") } }),
      );
      const home = await page.goto("/");
      expect(home?.headers()["permissions-policy"]).toContain("microphone=(self)");
      await page.getByRole("link", { name: "Find sellers with Vois" }).click();
      const vois = page.getByRole("dialog", { name: "Vois" });
      await vois.getByLabel("Message Vois").fill("layanan email transaksional dengan anggaran Rp150.000");
      const response = page.waitForResponse((entry) => entry.url().endsWith("/api/search"));
      await vois.getByRole("button", { name: "Send" }).click();
      await page.waitForURL("**/vois");
      const output = await response;
      expect(output.ok(), await output.text()).toBe(true);
      await page.getByRole("heading", { name: "1 seller found" }).waitFor();
      expect(await page.getByRole("region", { name: "Listed prices within your limit" }).count()).toBe(0);
      // The flow that the home page shows: every offer in the budget is signed, checked here, and the best one leads on.
      const prices = page.getByRole("region", { name: "Signed prices" });
      await prices.getByText("Lowest verified estimate", { exact: true }).waitFor();
      await prices.getByText("Verified", { exact: true }).waitFor();
      expect(await prices.getByText("Rp99.000", { exact: true }).count()).toBe(1);
      const next = prices.getByRole("link", { name: "Continue with AcmeMail" });
      expect(await next.getAttribute("href")).toBe("/agents/acmemail.example/quote?offer=offer_start");
      expect(await prices.getByText(/Rp349\.000|Rp679\.000/).count()).toBe(0);
      await next.click();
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
        await page.route(`https://${domain}/.well-known/jwks.json`, async (route) =>
          route.fulfill({ json: await sellerKeys(site.url, domain), headers: { "Access-Control-Allow-Origin": "*" } }),
        );
      }
      await page.goto("/vois");
      await page.getByText("Budget, billing and voice settings", { exact: true }).click();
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
        const publicKey = keys.find(({ kid }: { kid: string }) => kid === quote.signature.keyId).x;
        expect(verifyQuote(quote, { publicKey, expected: { domain } }).valid).toBe(true);
      }

      const keyUrl = "https://two-mail.example/.well-known/jwks.json";
      const published = await sellerKeys(site.url, "two-mail.example");
      for (const keys of [published.keys.map((entry) => ({ ...entry, x: key.publicKey })), []]) {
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
