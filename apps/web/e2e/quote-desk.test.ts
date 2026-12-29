import { type Browser, type BrowserContext, chromium, type Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { createTestKey, keyFile, LONG_OFFER_TITLE, OTHER_SELLER } from "../test/seller-fixture.js";

let browser: Browser;
let context: BrowserContext;
let page: Page;
let problems: string[];
/** What acmemail.example answers for its public key file. Null means that it has none. */
let published: unknown;

beforeAll(async () => {
  browser = await chromium.launch({
    ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" }),
    args: ["--use-fake-device-for-media-stream"],
  });
});
afterAll(() => browser?.close());

beforeEach(async () => {
  published = keyFile(inject("sellerKey"));
  problems = [];
  context = await browser.newContext({ baseURL: inject("baseUrl") });
  await context.route("https://acmemail.example/**", (route) =>
    published === null
      ? route.fulfill({ status: 404, body: "Not found" })
      : route.fulfill({ json: published, headers: { "access-control-allow-origin": "*" } }),
  );
  page = await context.newPage();
  page.setDefaultTimeout(8_000);
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().includes("Failed to load resource")) problems.push(message.text());
  });
  await page.goto("/agents/acmemail.example/quote");
});
afterEach(async () => {
  await context.close();
  expect(problems).toEqual([]);
});

const at = (id: string) => page.getByTestId(id);
const status = async (label: string) => at("quote-status").getByText(label, { exact: true }).waitFor();
const getQuote = () => at("get-quote").click();

describe("the quote desk", () => {
  it("gets a signed price, checks it with the seller's key and records the agreement", async () => {
    await getQuote();
    await status("Verified");
    expect(await at("quote-total").textContent()).toBe("Rp99.000");
    expect(await at("quote-basis").textContent()).toContain("Tax");
    await at("agree").click();
    await at("agreement").waitFor();
    expect(await at("agreement").textContent()).toContain("Nothing was ordered or charged");
  });

  it("walks from a signed quote through one payment confirmation without sending a payment request", async () => {
    await at("offer-offer_grow").click();
    await getQuote();
    await status("Verified");
    await page.getByRole("link", { name: "Try demo checkout" }).click();
    await page.getByRole("heading", { level: 1, name: "Demo checkout" }).waitFor();
    expect(await at("demo-amount").textContent()).toContain("Rp349.000");

    const writes: string[] = [];
    page.on("request", (request) => {
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method())) writes.push(request.url());
    });
    await page.getByRole("button", { name: "Confirm demo payment" }).click();
    await page.getByRole("heading", { name: "Demo payment successful" }).waitFor();
    expect(await page.getByText("No money was charged.", { exact: true }).count()).toBeGreaterThan(0);
    expect(writes).toEqual([]);
    await page.getByRole("link", { name: "Back to quote" }).click();
    await page.waitForURL("**/agents/acmemail.example/quote?offer=offer_grow");
    expect(await at("offer-offer_grow").getAttribute("aria-pressed")).toBe("true");
  });

  it("opens the exact offer from the agent answer without making the buyer pick it again", async () => {
    await page.goto("/agents/acmemail.example");
    await page.getByLabel("Your question").fill("Berapa harga paket Start?");
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    const answer = page.getByTestId("site-answer");
    expect(await answer.textContent()).toContain("99,000");
    await answer.getByRole("link", { name: "Try demo checkout" }).click();
    await page.getByRole("heading", { level: 1, name: "Demo checkout" }).waitFor();
    expect(await at("demo-amount").textContent()).toContain("Rp99.000");
  });

  it("shows a declined payment and lets the buyer recover on a phone", async () => {
    await page.setViewportSize({ width: 393, height: 852 });
    await page.goto("/demo/payment?amount=1");
    const review = page.getByRole("heading", { name: "Review your payment" });
    await review.waitFor();
    expect(await review.evaluate((element) => element === document.activeElement)).toBe(false);
    expect(await at("demo-amount").textContent()).toContain("USD 49.00");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(393);
    await page.getByText("Test a declined payment", { exact: true }).click();
    await page.getByRole("checkbox", { name: "Simulate a decline" }).check();
    await page.getByRole("button", { name: "Confirm demo payment" }).click();
    await page.getByRole("heading", { name: "Demo payment declined" }).waitFor();
    await page.getByRole("button", { name: "Try again" }).press("Enter");
    await expect.poll(() => review.evaluate((element) => element === document.activeElement)).toBe(true);
    await page.getByRole("button", { name: "Confirm demo payment" }).click();
    await page.getByRole("heading", { name: "Demo payment successful" }).waitFor();
  });

  it("asks nothing from the seller's site before the visitor asks for a quote", async () => {
    const requests: string[] = [];
    page.on("request", (request) => requests.push(request.url()));
    await page.reload();
    await at("offer-offer_grow").click();
    expect(requests.filter((url) => new URL(url).hostname === "acmemail.example")).toEqual([]);
  });

  it("shows a changed price as invalid and lets nobody agree to it", async () => {
    await getQuote();
    await status("Verified");
    await page.getByText("Try to break it").click();
    await at("tamper").click();
    await status("Invalid");
    expect(await at("agree").isDisabled()).toBe(true);
    await at("tamper").click();
    await status("Verified");
  });

  it("keeps demo checkout available for a different offer after an invalid quote", async () => {
    published = keyFile(createTestKey().publicKey);
    await getQuote();
    await status("Invalid");
    const demo = page.getByRole("link", { name: "Try demo checkout" });
    expect(await demo.count()).toBe(0);
    await at("offer-offer_grow").click();
    expect(await demo.getAttribute("href", { timeout: 2_000 })).toBe("/demo/payment?seller=acmemail.example&offer=offer_grow");
  });

  it("lets the server refuse a price above the signed limit", async () => {
    await at("offer-offer_grow").click();
    await getQuote();
    await status("Verified");
    await page.getByLabel(/Spending limit/).fill("100.000");
    await at("agree").click();
    await at("quote-error").waitFor();
    expect(await at("quote-error").textContent()).toContain("above the buyer's spending limit");
    expect(await at("agreement").count()).toBe(0);
  });

  it("does not trust a quote signed with a key the seller does not publish", async () => {
    published = keyFile(createTestKey().publicKey);
    await getQuote();
    await status("Invalid");
    expect(await at("agree").isDisabled()).toBe(true);
  });

  it("says when the seller has withdrawn the key or publishes none", async () => {
    published = keyFile(inject("sellerKey"), { status: "revoked" });
    await getQuote();
    await status("Invalid");
    published = null;
    await at("offer-offer_scale").click();
    await getQuote();
    await status("Not checked");
    expect(await at("agree").isDisabled()).toBe(true);
  });

  it("sends the visitor to the seller when there is no price", async () => {
    await at("offer-offer_contact_us_for_custom_pricing").click();
    expect(await at("custom-quote-panel").textContent()).toContain("does not make one up");
    expect(await at("get-quote").count()).toBe(0);
  });

  it("keeps the selected price and quote action visible before scrolling on a phone", async () => {
    await page.setViewportSize({ width: 393, height: 852 });
    await at("offer-offer_grow").click();
    const action = await at("get-quote").boundingBox();
    const price = await page.getByTestId("mobile-quote-price").boundingBox();
    expect(action).not.toBeNull();
    expect(price).not.toBeNull();
    expect(action!.y + action!.height).toBeLessThanOrEqual(852);
    expect(price!.y + price!.height).toBeLessThanOrEqual(852);
    expect(await page.getByTestId("mobile-quote-price").textContent()).toContain("Rp349.000");
    await getQuote();
    await status("Verified");
  });

  it.each([375, 1280])("fits a screen %i pixels wide", async (width) => {
    await page.setViewportSize({ width, height: 800 });
    await getQuote();
    await status("Verified");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });
});

describe("another seller", () => {
  beforeEach(async () => {
    const own = await (await context.request.get(`/agents/${OTHER_SELLER}/keys.json`)).json();
    await context.route(`https://${OTHER_SELLER}/**`, (route) =>
      route.fulfill({ json: own, headers: { "access-control-allow-origin": "*" } }),
    );
  });

  it("labels the demo amount as the listed price when the signed total includes tax", async () => {
    await page.goto(`/agents/${OTHER_SELLER}/quote?offer=offer_scale`);
    await getQuote();
    await status("Verified");
    expect(await at("quote-total").textContent()).toBe("USD 21.99");
    await page.getByRole("link", { name: "Try demo checkout" }).click();
    await page.getByRole("heading", { name: "Review your payment" }).waitFor();
    expect(await at("demo-amount").textContent()).toContain("USD 19.99");
    expect(await page.getByText("Listed price", { exact: true }).isVisible()).toBe(true);
    expect(await page.getByText("Demo total", { exact: true }).count()).toBe(0);
  });

  it("wraps an unbroken offer title inside demo checkout on a phone", async () => {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto(`/demo/payment?seller=${OTHER_SELLER}&offer=offer_scale`);
    const title = page.getByText(LONG_OFFER_TITLE, { exact: true });
    await title.waitFor();
    expect(await title.evaluate((value) => value.getBoundingClientRect().right)).toBeLessThanOrEqual(320);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  });

  it("is reached from the home page, and its own key and currency are used", async () => {
    await page.goto("/");
    await page.getByRole("link", { name: "Get a signed quote" }).click();
    await page.locator(`a[href="/agents/${OTHER_SELLER}/quote"]`).click();
    await page.waitForURL(`**/agents/${OTHER_SELLER}/quote`);
    await getQuote();
    await status("Verified");
    expect(await at("quote-total").textContent()).toBe("USD 19.99");
    await page.getByLabel(/Spending limit in USD/).fill("19.98");
    await at("agree").click();
    await at("quote-error").waitFor();
    await page.getByLabel(/Spending limit in USD/).fill("19.99");
    await at("agree").click();
    await at("agreement").waitFor();
  });

  it("is also reached from the page of its agent", async () => {
    await page.goto(`/agents/${OTHER_SELLER}`);
    await page.getByRole("link", { name: "Get a signed quote" }).click();
    await getQuote();
    await status("Verified");
  });

  it("opens the policy for that seller on that page only", async () => {
    const policy = async (path: string) => (await context.request.get(path)).headers()["content-security-policy"];
    expect(await policy(`/agents/${OTHER_SELLER}/quote`)).toContain(`https://${OTHER_SELLER}`);
    expect(await policy(`/agents/${OTHER_SELLER}`)).not.toContain(`https://${OTHER_SELLER}`);
    expect((await context.request.get("/agents/example.com/quote")).status()).toBe(404);
  });
});

describe("public endpoints", () => {
  it("answers other agents and publishes a card and a key", async () => {
    const card = await context.request.get("/.well-known/agent-card.json");
    expect(card.headers()["access-control-allow-origin"]).toBe("*");
    expect((await card.json()).skills).toHaveLength(2);
    const keys = await context.request.get("/.well-known/xvois-keys.json");
    expect(keys.headers()["access-control-allow-origin"]).toBe("*");
    const answer = await context.request.post("/a2a", {
      headers: { "A2A-Version": "1.0" },
      data: {
        jsonrpc: "2.0",
        id: "1",
        method: "SendMessage",
        params: {
          message: {
            messageId: "m1",
            role: "ROLE_USER",
            parts: [{ data: { action: "request_quote", seller: "acmemail.example", offerId: "offer_start" } }],
          },
        },
      },
    });
    expect(answer.status()).toBe(200);
    expect(await answer.text()).toContain('"alg":"ed25519"');
  });
});

describe("buyer voice", () => {
  it("rejects cross-origin audio and refuses unknown sellers before opening a native session", async () => {
    const path = "/agents/acmemail.example/voice";
    const foreign = await context.request.post(path, { headers: { origin: "https://example.org" }, data: { audio: "AAA=" } });
    expect(foreign.status()).toBe(403);
    const origin = inject("baseUrl");
    const invalid = await context.request.post(path, { headers: { origin }, data: { audio: "invalid" } });
    expect(invalid.status()).toBe(400);
    const unknown = await context.request.post("/agents/unknown.example/voice", { headers: { origin }, data: { audio: "AAA=" } });
    expect(unknown.status()).toBe(404);
  });

  it("captures audio, plays the native reply, and keeps the checkout actions in chat", async () => {
    await context.grantPermissions(["microphone"]);
    await page.addInitScript(() => {
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (...args) {
        document.documentElement.dataset.playedPcm = String(this.buffer?.sampleRate ?? 0);
        return start.apply(this, args);
      };
    });
    let sent = 0;
    await context.route("**/agents/acmemail.example/voice", (route) => {
      const body = route.request().postDataJSON();
      sent = Buffer.from(body.audio, "base64").length;
      return route.fulfill({
        json: {
          question: "How much is Start?",
          answer: { text: "Start costs Rp99.000.", answered: true, sources: [], offerIds: ["offer_start"] },
          audio: Buffer.alloc(2400).toString("base64"),
        },
      });
    });
    const response = await page.goto("/agents/acmemail.example");
    expect(response?.headers()["permissions-policy"]).toContain("microphone=(self)");
    await page.getByRole("button", { name: "Use microphone" }).click();
    await page.getByRole("button", { name: "Cancel recording" }).click();
    expect(sent).toBe(0);
    await page.getByRole("button", { name: "Use microphone" }).click();
    await page.getByRole("button", { name: "Send voice question" }).waitFor();
    await page.getByRole("status").filter({ hasText: "Recording" }).waitFor();
    // Wait for the worklet to receive input before pressing send.
    await page.waitForTimeout(300);
    await page.getByRole("button", { name: "Send voice question" }).click();
    const answer = at("site-answer");
    await answer.getByText("Start costs Rp99.000.").waitFor();
    await answer.getByRole("link", { name: "Try demo checkout" }).waitFor();
    await page.locator('html[data-played-pcm="24000"]').waitFor({ state: "attached" });
    expect(sent).toBeGreaterThan(0);
  });

  it("keeps typed questions available when microphone permission is denied", async () => {
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("Denied", "NotAllowedError"));
    });
    await page.goto("/agents/acmemail.example");
    await page.getByRole("button", { name: "Use microphone" }).click();
    await page.getByRole("status").filter({ hasText: "Microphone access was denied." }).waitFor();
    await page.getByLabel("Your question").fill("Berapa harga paket Start?");
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await at("site-answer")
      .getByText(/99,000/)
      .waitFor();
  });
});
