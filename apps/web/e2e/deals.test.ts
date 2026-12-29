import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyQuote } from "@xvois/trust";
import { type Browser, chromium, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it, onTestFailed, vi } from "vitest";
import { type SiteServer, startSite } from "./site-server.js";

/** From a price request to a won deal, in Chrome, on the production build with a store on disk. */
const OWNER = "owner@team.example";
const DOMAIN = "team.localhost";

let folder: string;
let mail: string;
let shop: Server;
let site: SiteServer;
let browser: Browser;
let owner: Page;
let buyer: Page;
let dealUrl: string;
const problems: string[] = [];

async function open(): Promise<Page> {
  const context = await browser.newContext({ baseURL: site.url, viewport: { width: 1280, height: 900 } });
  context.setDefaultTimeout(10_000);
  const page = await context.newPage();
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) problems.push(message.text());
  });
  return page;
}

async function call(page: Page, method: string, path: string, body?: unknown) {
  const answer = await page.evaluate(
    async ([method, path, body]) => {
      const response = await fetch(path as string, {
        method: method as string,
        ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
      });
      return { status: response.status, body: await response.json() };
    },
    [method, path, body] as const,
  );
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return answer.body;
}

/** As the agent of another company sends it. */
async function askAgent(data: Record<string, unknown>) {
  const response = await buyer.request.post(`/agents/${DOMAIN}/a2a`, {
    headers: { "A2A-Version": "1.0" },
    data: {
      jsonrpc: "2.0",
      id: "firm-quote",
      method: "SendMessage",
      params: { message: { messageId: randomBytes(8).toString("hex"), role: "ROLE_USER", parts: [{ data }] } },
    },
  });
  expect(response.status()).toBe(200);
  const { result } = await response.json();
  return result.message.parts.find((part: { data?: object }) => part.data)?.data;
}

const mails = async () =>
  Promise.all(
    (await readdir(mail))
      .filter((name) => name.endsWith(".json"))
      .sort()
      .map(async (name) => JSON.parse(await readFile(join(mail, name), "utf8")) as { to: string; subject: string; text: string }),
  );

/** On a phone nothing may stick out at the side. `XVOIS_E2E_SHOTS` keeps a picture of each page to look at. */
async function fits(page: Page, name: string): Promise<void> {
  const shots = process.env.XVOIS_E2E_SHOTS;
  if (shots) await page.screenshot({ path: join(shots, `${name}-1280.png`), fullPage: true });
  await page.setViewportSize({ width: 360, height: 740 });
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (shots) await page.screenshot({ path: join(shots, `${name}-360.png`), fullPage: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  expect(wide, `${name} on a phone`).toBeLessThanOrEqual(0);
}

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "xvois-deals-"));
  mail = await mkdtemp(join(folder, "mail-"));
  const dns = join(folder, "dns.json");
  await writeFile(dns, "{}");
  shop = createServer((_request, response) =>
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<html><head><title>Team Tools</title></head><body><main>
        <h1>Team Tools</h1><p>Software for teams.</p>
        <div data-package="support"><h3>Support session</h3><span>Rp 100.000</span></div>
        <script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Mail Starter","description":"Includes 1,000 email sends","offers":{"@type":"Offer","price":"10.00","priceCurrency":"USD"}}</script>
        <p>Prices exclude applicable taxes and payment provider fees.</p>
      </main></body></html>`),
  );
  const port = await new Promise<number>((done) => shop.listen(0, "127.0.0.1", () => done((shop.address() as AddressInfo).port)));
  site = await startSite({
    root: process.cwd(),
    host: "localhost",
    env: () => ({
      XVOIS_DEALS: "true",
      XVOIS_STORE: "sqlite",
      XVOIS_SQLITE_PATH: join(folder, "store.sqlite"),
      XVOIS_AUTH_SECRET: randomBytes(32).toString("base64"),
      XVOIS_SELLER_MASTER_KEY: randomBytes(32).toString("base64"),
      XVOIS_MAIL_DIR: mail,
      XVOIS_ALLOW_LOOPBACK_SITES: "true",
      XVOIS_TEST_DNS_FILE: dns,
    }),
  });
  browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" });
  owner = await open();
  buyer = await open();

  await owner.goto("/signin");
  await owner.getByLabel("Email address").fill(OWNER);
  await owner.getByRole("button", { name: "Email me a code" }).click();
  await owner.getByLabel("6-digit code").waitFor();
  await vi.waitFor(async () => expect(await mails()).toHaveLength(1), 5_000);
  await owner.getByLabel("6-digit code").fill(/\b\d{6}\b/.exec((await mails())[0]?.text ?? "")?.[0] ?? "");
  // The form can send itself when the code is complete.
  await owner
    .getByRole("button", { name: "Sign in", exact: true })
    .click({ timeout: 2_000 })
    .catch(() => undefined);
  await owner.waitForURL(/\/sites/);

  const preview = await call(owner, "POST", "/api/sites/previews", { url: `http://${DOMAIN}:${port}/` });
  const made = await call(owner, "POST", "/api/sites", { previewId: preview.id });
  await writeFile(dns, JSON.stringify({ [made.claim.dns.name]: [made.claim.dns.value] }));
  const proven = await call(owner, "POST", `/api/sites/${DOMAIN}/verify`, { method: "dns-txt" });
  await call(owner, "PUT", `/api/sites/${DOMAIN}/content`, {
    pages: proven.pages.map(({ url, fingerprint }: { url: string; fingerprint: string }) => ({ url, fingerprint })),
    offers: [],
    statements: [{ kind: "price", title: "Team plan", amount: 100_000, currency: "IDR", period: "month" }],
    hostedQuoteKey: true,
  });
  await call(owner, "POST", `/api/sites/${DOMAIN}/publish`, {});
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await site?.stop();
  shop?.closeAllConnections();
  shop?.close();
  await rm(folder, { recursive: true, force: true });
});

const onFailure = () =>
  onTestFailed(async () => {
    for (const page of [owner, buyer]) console.log(page.url(), await page.locator("main").ariaSnapshot({ timeout: 2_000 }).catch(String));
    console.log(site.log().slice(-3_000));
  });

describe("a price request that becomes a deal", () => {
  it("is what the home page promises while deals are switched on", async () => {
    onFailure();
    await buyer.goto("/");
    await buyer.getByRole("heading", { level: 1, name: "Turn price requests into deals" }).waitFor();
    expect(await buyer.title()).toBe("XVOIS: Turn price requests into deals");
    await buyer.getByRole("link", { name: "See an example deal" }).click();
    expect(await buyer.locator("#example").textContent()).toContain("$5,100");
    await fits(buyer, "home");
  });

  it("plays the example again and again without moving the page", async () => {
    onFailure();
    const scene = buyer.locator("#example [data-example]");
    const height = (await scene.boundingBox())?.height;
    const agreed = () =>
      scene.getByText("Agreed", { exact: true }).evaluate((element) => Number(getComputedStyle(element.parentElement ?? element).opacity));
    await expect.poll(agreed, { timeout: 15_000 }).toBe(0);
    await expect.poll(agreed, { timeout: 15_000 }).toBe(1);
    expect((await scene.boundingBox())?.height).toBe(height);
  });

  it("starts with rules of the owner, and buyers see nothing before that", async () => {
    onFailure();
    await buyer.goto(`/agents/${DOMAIN}`);
    await buyer.getByRole("heading", { level: 1, name: /Ask Team Tools/ }).waitFor();
    expect(await buyer.getByText("Get a price for your team").count()).toBe(0);

    await owner.goto(`/sites/${DOMAIN}?tab=deals`);
    await owner.getByRole("button", { name: "Set the rules for Team plan" }).click();
    await owner.getByLabel(/^What is one/).fill("user");
    await owner.getByLabel(/^Largest quantity/).fill("500");
    await owner.getByRole("button", { name: "Add a quantity discount" }).click();
    await owner.getByLabel("From quantity").fill("50");
    await owner.getByLabel("Quantity discount in percent").fill("5");
    await owner.getByLabel(/^Discount for a year/).fill("10");
    await owner.getByLabel(/^Most that you give/).fill("15");
    await owner.getByText(/lowest price .*Rp85\.000/).waitFor();
    await fits(owner, "deal-rules");
    await owner.getByRole("button", { name: "Save the rules" }).click();
    await owner.getByText(/5% from 50 × user, 10% for a year in advance, at most 15%/).waitFor();
  });

  it("trades a lower price for a year in advance, and shows it before asking who the buyer is", async () => {
    onFailure();
    await buyer.goto(`/agents/${DOMAIN}`);
    await buyer.getByLabel("Quantity (user)").fill("40");
    await buyer.getByRole("button", { name: "See the price" }).click();
    await buyer.getByText("Rp4.000.000", { exact: true }).waitFor();
    await fits(buyer, "price-request");
    await buyer.getByRole("button", { name: /^Pay a year in advance: Rp90\.000 per user/ }).click();
    await buyer.getByText("Rp43.200.000", { exact: true }).waitFor();
    const privacy = await buyer.getByRole("main").getByRole("link", { name: "Privacy" }).getAttribute("href");
    await buyer.getByLabel("Email or phone").fill("buyer@company.example");
    await buyer.getByLabel(/What should the seller know/).fill("We start in March.");
    await buyer.getByRole("button", { name: "Send the request" }).click();
    await buyer.waitForURL(/\/deals\/\d{13}-/);
    dealUrl = buyer.url();
    await buyer.getByText("Your browser verified the signature", { exact: false }).waitFor();
    await fits(buyer, "deal");

    await owner.goto(privacy ?? "");
    await owner.getByText(/^90 days after your request/).waitFor();
    await fits(owner, "privacy");
  });

  it("brings what the rules do not cover to the owner, who decides", async () => {
    onFailure();
    await buyer.getByLabel("Your price for one user in IDR").fill("80.000");
    await buyer.getByRole("button", { name: "Ask the seller" }).click();
    await buyer.getByText(/You asked for Rp80\.000 per user/).waitFor();
    await expect.poll(async () => (await mails()).at(-1)?.subject).toBe(`A buyer on ${DOMAIN} waits for your price`);

    await owner.goto(`/sites/${DOMAIN}`);
    await owner.getByRole("link", { name: "Deals, 1 to check" }).click();
    await owner.getByText("The buyer asks for Rp80.000 per user a month.").waitFor();
    await owner.getByLabel("Discount in percent").fill("18");
    await owner.getByText(/That is Rp82\.000 per user/).waitFor();
    await fits(owner, "deals-waiting");
    await owner.getByRole("button", { name: "Offer this price" }).click();
    await owner.getByText("Price sent").waitFor();
  });

  it("ends with a price that both agreed to, and nothing ordered", async () => {
    onFailure();
    await buyer.goto(dealUrl);
    await buyer.getByText("Rp39.360.000", { exact: true }).waitFor();
    await buyer.getByRole("button", { name: "Agree to this price" }).click();
    await buyer.getByText("You agreed to this price.").waitFor();
    await fits(buyer, "deal-agreed");
    await expect.poll(async () => (await mails()).at(-1)?.subject).toBe(`A buyer on ${DOMAIN} agreed to a price`);
    expect(JSON.stringify(await mails())).not.toMatch(/buyer@company|March/);

    await owner.goto(`/sites/${DOMAIN}?tab=deals`);
    await owner.getByLabel("Payment link for this deal").fill("https://pay.example/link/team-40");
    await owner.getByRole("button", { name: "Show the link to the buyer" }).click();
    await owner.getByText("The buyer sees this link: https://pay.example/link/team-40").waitFor();
    await fits(owner, "deals-pay-link");
    await buyer.reload();
    const pay = buyer.getByRole("link", { name: /Continue at pay\.example/ });
    await pay.waitFor();
    expect(await pay.getAttribute("href")).toBe("https://pay.example/link/team-40");
    await fits(buyer, "deal-pay");

    await owner.getByRole("button", { name: "Mark as won: Team plan" }).click();
    await owner.getByText("Won", { exact: true }).waitFor();
    await fits(owner, "deals-won");
  });

  it("gives another company's agent the price of the page, and leaves the decision to a person", async () => {
    onFailure();
    const response = await buyer.request.get(`/agents/${DOMAIN}/agent-card.json`);
    expect((await response.json()).skills.map(({ id }: { id: string }) => id)).toEqual(
      expect.arrayContaining(["price_deal", "request_deal", "get_deal"]),
    );
    const { deals } = await askAgent({ action: "list_offers" });
    const terms = { offerId: deals[0].offerId, quantity: 40, payment: "yearly" };
    const { estimate } = await askAgent({ action: "price_deal", ...terms });
    const made = await askAgent({ action: "request_deal", ...terms, contact: "agent-buyer@company.example" });
    expect(made).toMatchObject({ agreed: false, deal: { status: "offered", price: estimate.price } });
    await buyer.goto(new URL(made.dealUrl).pathname);
    await buyer.getByRole("button", { name: "Agree to this price" }).click();
    await buyer.getByText("You agreed to this price.").waitFor();
    expect(await askAgent({ action: "get_deal", token: made.token })).toMatchObject({ agreed: true });
    expect(site.log()).not.toMatch(/agent-buyer@company/);
  });

  it("keeps the address of a deal secret and logs no contact", async () => {
    onFailure();
    const response = await fetch(dealUrl);
    expect(await response.text()).toMatch(/noindex/);
    expect((await fetch(`${dealUrl}0`.replace("/deals/", "/api/deals/"))).status).toBe(404);
    expect(site.log()).not.toMatch(/buyer@company/);
    expect(problems).toEqual([]);
  });

  it("turns seller-confirmed costs into the same firm quote in Chrome and A2A", async () => {
    onFailure();
    await owner.goto(`/sites/${DOMAIN}?tab=prices`);
    await owner.getByRole("checkbox", { name: /Support session/ }).check();
    await owner.getByText("Tax and buy link", { exact: false }).filter({ hasText: "Support session" }).click();
    await owner.getByLabel("Tax rate for Support session (%)").fill("10");
    await owner.getByLabel(/Payment provider fees for Support session in IDR/i).fill("2.000");
    await owner.getByRole("button", { name: "Save", exact: true }).click();
    await owner.getByText("Your choices are saved.").waitFor();

    await expect
      .poll(
        async () => {
          const { offers } = await askAgent({ action: "list_offers" });
          return offers.map(({ id }: { id: string }) => id);
        },
        { timeout: 8_000, interval: 1_000 },
      )
      .toContain("offer_support_session");
    await buyer.goto(`/agents/${DOMAIN}/quote?offer=offer_support_session`);
    await buyer.getByTestId("get-quote").click();
    await buyer.getByTestId("quote-status").getByText("Verified", { exact: true }).waitFor();
    expect(await buyer.getByTestId("quote-total").textContent()).toBe("Rp112.000");
    await buyer.getByText("Quoted total", { exact: false }).waitFor();
    expect(await buyer.getByText("Tax (10%)", { exact: true }).count()).toBe(1);
    expect(await buyer.getByTestId("quote-basis").count()).toBe(0);
    await buyer.getByTestId("agree").click();
    await buyer
      .getByTestId("agreement")
      .getByText(/Nothing was ordered or charged/)
      .waitFor();

    const { quote } = await askAgent({ action: "request_quote", offerId: "offer_support_session" });
    expect(quote).toMatchObject({
      priceBasis: "firm",
      totals: {
        subtotal: { amount: 100_000 },
        tax: { amount: 10_000 },
        fees: { amount: 2_000 },
        total: { amount: 112_000, currency: "IDR" },
      },
    });
    const { keys } = await call(buyer, "GET", `/agents/${DOMAIN}/keys.json`);
    expect(verifyQuote(quote, { publicKey: keys[0].publicKey, expected: { domain: DOMAIN, offerId: "offer_support_session" } }).valid).toBe(
      true,
    );
  });

  it("lets the owner opt an email pack into comparison and publishes its capacity through A2A", async () => {
    onFailure();
    await owner.goto(`/sites/${DOMAIN}?tab=prices`);
    const pack = owner.getByRole("listitem").filter({ has: owner.getByRole("checkbox", { name: /Mail Starter/ }) });
    await pack.getByRole("checkbox").check();
    await pack.getByText("Tax and buy link", { exact: false }).first().click();
    await pack.getByLabel(/^Emails per pack/).fill("1000");
    await pack.getByLabel(/^Maximum packs/).fill("2");
    await owner.getByRole("button", { name: "Save", exact: true }).click();
    await owner.getByText("Your choices are saved.").waitFor();
    const { offers } = await call(owner, "GET", `/api/sites/${DOMAIN}`);
    const published = offers.find(({ title }: { title: string }) => title === "Mail Starter");
    expect(published).toMatchObject({ comparison: { emailsPerPack: 1000, maxPacks: 2 } });
    await expect
      .poll(async () => (await askAgent({ action: "list_offers" })).comparison, { timeout: 8_000, interval: 1_000 })
      .toMatchObject({
        [published.id]: { emailsPerPack: 1000, maxPacks: 2 },
      });
    const { quote } = await askAgent({ action: "request_quote", offerId: published.id });
    expect(quote.conditions).toContain("One pack includes 1000 emails.");
  });
});
