import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SendMessageRequest } from "@a2a-js/sdk";
import { ClientFactory } from "@a2a-js/sdk/client";
import { FirestoreStore, SqliteStore, type Store } from "@xvois/store";
import { quoteSchema, verifyQuote } from "@xvois/trust";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed } from "vitest";
import { type FakeGoogle, startFakeGoogle } from "../../../packages/identity/test/fake-google.js";
import { DAY_MS, timedId } from "../../../packages/onboarding/src/limits.js";
import { SITES, type SiteRecord } from "../../../packages/onboarding/src/site-record.js";
import { QUEUE, type QueueEntry } from "../../../packages/onboarding/src/site-service.js";
import { findQuotePublicKey } from "../lib/quote-jwks.js";
import { type SiteServer, startSite } from "./site-server.js";

/**
 * The whole way of an owner, in Chrome, on the production build with a store on disk. Only three things are played: the
 * mail box is a folder, Google is a local provider, and DNS is a file. The steps build on each other, in this order.
 */
const ANA = "ana@shop.example";
const DOMAIN = "shop.localhost";
const BLOCKED_DOMAIN = "blocked.localhost";
const CLEANING_DOMAIN = "cleaning.localhost";
const JOB_TOKEN = randomBytes(24).toString("hex");
const OPERATOR_TOKEN = randomBytes(24).toString("hex");

/** A website that sells by the piece, by the square metre and by the year. */
const cleaningPage = `<!doctype html><html lang="id"><head><title>Bersih Rumah</title></head><body><main><h1>Layanan</h1><section>${[
  ["Cuci Sofa", "Mulai dari", "Rp 70.000/dudukan"],
  ["Cuci Karpet", "Mulai dari", "Rp 40.000/m²"],
  ["Langganan Kantor", "<b>Rp4jt</b><span>/tahun</span>", "Setara Rp333rb/bulan"],
]
  .map(([name, ...lines]) => `<article><h3>${name}</h3>${lines.map((line) => `<p>${line}</p>`).join("")}</article>`)
  .join("")}</section></main></body></html>`;

let folder: string;
let mail: string;
let dns: string;
let store: Store;
let google: FakeGoogle;
let shop: Server;
let shopUrl: string;
let price = "19.00";
let shopIsDown = false;
let assistant: Server;
let assistantUrl: string;
let site: SiteServer;
let browser: Browser;
let ana: BrowserContext;
let page: Page;
let buyerOfferId: string | undefined;
const problems: string[] = [];
const secrets: string[] = [];

const listen = (server: Server) =>
  new Promise<number>((done) => server.listen(0, "127.0.0.1", () => done((server.address() as AddressInfo).port)));

const shopPage = () => `<!doctype html><html><head><title>Ana's Bikes</title>
  <script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org",
    "@type": "Product",
    name: "Bike check",
    offers: { "@type": "Offer", price, priceCurrency: "USD", availability: "https://schema.org/InStock" },
  })}</script></head><body><main><h1>Ana's Bikes</h1>
  <p><a href="/hours">Opening hours</a></p>
  <h2>Bike check</h2><p>A bike check costs $${price} and takes one hour.</p></main></body></html>`;

const hoursPage = `<!doctype html><html><head><title>Opening hours</title></head><body><main><h1>Opening hours</h1>
  <p>The workshop is open from Monday to Friday, 9 am to 5 pm.</p></main></body></html>`;

async function newContext(): Promise<BrowserContext> {
  const context = await browser.newContext({ baseURL: site.url, viewport: { width: 1280, height: 900 } });
  context.setDefaultTimeout(10_000);
  return context;
}

function watch(target: Page): Page {
  target.on("pageerror", (error) => problems.push(error.message));
  target.on("console", (message) => {
    // Chrome also logs each refused request. Those are part of the tests.
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) problems.push(message.text());
  });
  return target;
}

async function codeFor(address: string, after: number): Promise<string> {
  for (let tries = 0; tries < 50; tries += 1) {
    const names = (await readdir(mail)).filter((name) => name.endsWith(".json")).sort();
    const mails = await Promise.all(
      names.slice(after).map(async (name) => JSON.parse(await readFile(join(mail, name), "utf8")) as { to: string; text: string }),
    );
    const code = mails.filter(({ to }) => to === address).map(({ text }) => /\b\d{6}\b/.exec(text)?.[0])[0];
    if (code) {
      secrets.push(code);
      return code;
    }
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`No code for ${address}.`);
}

const mailCount = async () => (await readdir(mail)).filter((name) => name.endsWith(".json")).length;

/** A request from inside the page, so it has the cookie and the origin of the person. */
const call = (target: Page, method: string, path: string, body?: unknown) =>
  target.evaluate(
    async ([method, path, body]) => {
      const response = await fetch(path as string, {
        method: method as string,
        ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
      });
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : undefined };
    },
    [method, path, body] as const,
  );

/** On a phone nothing may stick out at the side. `XVOIS_E2E_SHOTS` keeps a picture of each page to look at. */
async function fitsPhone(target: Page, name: string): Promise<void> {
  await target.setViewportSize({ width: 360, height: 740 });
  const wide = await target.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (process.env.XVOIS_E2E_SHOTS) {
    await target.screenshot({ path: join(process.env.XVOIS_E2E_SHOTS, `${name}-360.png`), fullPage: true });
    await target.setViewportSize({ width: 1280, height: 900 });
    await target.screenshot({ path: join(process.env.XVOIS_E2E_SHOTS, `${name}-1280.png`), fullPage: true });
  }
  await target.setViewportSize({ width: 1280, height: 900 });
  expect(wide, `${name} on a phone`).toBeLessThanOrEqual(0);
}

let visitors = 0;

/** Every question comes from another visitor, because one address may ask only 30 times a minute. */
async function askAgent(input: string | Record<string, unknown>): Promise<string> {
  visitors += 1;
  const response = await fetch(`${site.url}/agents/${DOMAIN}/a2a`, {
    method: "POST",
    headers: { "content-type": "application/json", "A2A-Version": "1.0", "x-forwarded-for": `198.51.100.${visitors}` },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "SendMessage",
      params: {
        message: {
          messageId: randomBytes(8).toString("hex"),
          role: "ROLE_USER",
          parts: [typeof input === "string" ? { text: input } : { data: input }],
        },
      },
    }),
  });
  if (response.status === 429) throw new Error("The test asked too often.");
  return `${response.status} ${await response.text()}`;
}

async function discoverSellerCard(domain: string): Promise<string | undefined> {
  const response = await fetch(`${site.url}/.well-known/ai-catalog.json`);
  expect(response.status).toBe(200);
  const { entries } = (await response.json()) as { entries: Array<{ type: string; url: string }> };
  return entries.find(
    ({ type, url }) => type === "application/a2a-agent-card+json" && new URL(url).pathname === `/agents/${domain}/agent-card.json`,
  )?.url;
}

const operate = (path: string, bearer: string, body = {}) =>
  fetch(`${site.url}${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** Model the next day's due fixture without changing gRPC or browser clocks. */
async function makeDailyDue(): Promise<void> {
  const [site] = await store.list<SiteRecord>(SITES, { where: { field: "domain", value: DOMAIN }, limit: 1 });
  if (!site) throw new Error("The scheduler fixture is missing.");
  const at = Date.now() - DAY_MS;
  const queueId = timedId(at, randomBytes(8).toString("hex"));
  await store.transaction(async (tx) => {
    const record = await tx.get<SiteRecord>(SITES, site.id);
    if (!record) throw new Error("The scheduler fixture disappeared.");
    const entry = await tx.get<QueueEntry>(QUEUE, record.queueId);
    if (!entry) throw new Error("The scheduler fixture has no queue entry.");
    tx.delete(QUEUE, record.queueId);
    tx.set(QUEUE, queueId, entry);
    tx.set(SITES, site.id, { ...record, queueId, readAt: new Date(at).toISOString() });
  });
}

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "xvois-journey-"));
  mail = await mkdtemp(join(folder, "mail-"));
  dns = join(folder, "dns.json");
  await writeFile(dns, "{}");
  shop = createServer((request, response) => {
    if (shopIsDown) return void response.writeHead(503).end();
    if (request.url === "/robots.txt" && request.headers.host?.startsWith(`${BLOCKED_DOMAIN}:`)) {
      return void response.writeHead(200, { "content-type": "text/plain" }).end("User-agent: *\nDisallow: /\n");
    }
    const isCleaning = request.headers.host?.startsWith(`${CLEANING_DOMAIN}:`);
    const html = { "/": isCleaning ? cleaningPage : shopPage(), "/hours": hoursPage }[request.url ?? ""];
    if (!html) return void response.writeHead(404, { "content-type": "text/plain" }).end("Not found");
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(html);
  });
  shopUrl = `http://${DOMAIN}:${await listen(shop)}/`;
  assistant = createServer((request, response) => {
    if (request.url !== "/client.json") return void response.writeHead(200, { "content-type": "text/html" }).end("Back at the assistant");
    response.writeHead(200, { "content-type": "application/json" }).end(
      JSON.stringify({
        client_id: `${assistantUrl}/client.json`,
        client_name: "Test assistant",
        redirect_uris: ["http://127.0.0.1/callback"],
        grant_types: ["authorization_code", "refresh_token"],
      }),
    );
  });
  assistantUrl = `http://127.0.0.1:${await listen(assistant)}`;
  const client = { clientId: "xvois-test", clientSecret: randomBytes(24).toString("hex") };
  google = await startFakeGoogle(client);
  const keys = { auth: randomBytes(32).toString("base64"), master: randomBytes(32).toString("base64") };
  secrets.push(client.clientSecret, keys.auth, keys.master, JOB_TOKEN, OPERATOR_TOKEN);
  // Chosen once, because a server that starts again must find the same data.
  const database = `journey-${Date.now()}`;
  const sqlite = join(folder, "store.sqlite");
  store = process.env.FIRESTORE_EMULATOR_HOST
    ? new FirestoreStore({ databaseId: database, projectId: "xvois-test" })
    : new SqliteStore(sqlite);
  site = await startSite({
    root: process.cwd(),
    host: "localhost",
    env: () => ({
      // With the emulator of Firestore, the store of Cloud Run runs the same way.
      ...(process.env.FIRESTORE_EMULATOR_HOST
        ? { XVOIS_STORE: "firestore", XVOIS_FIRESTORE_DATABASE: database, GOOGLE_CLOUD_PROJECT: "xvois-test" }
        : { XVOIS_STORE: "sqlite", XVOIS_SQLITE_PATH: sqlite }),
      XVOIS_AUTH_SECRET: keys.auth,
      XVOIS_SELLER_MASTER_KEY: keys.master,
      XVOIS_MAIL_DIR: mail,
      XVOIS_GOOGLE_ISSUER: google.issuer,
      XVOIS_GOOGLE_CLIENT_ID: client.clientId,
      XVOIS_GOOGLE_CLIENT_SECRET: client.clientSecret,
      XVOIS_ALLOW_LOOPBACK_SITES: "true",
      XVOIS_TEST_DNS_FILE: dns,
      XVOIS_OAUTH_LOCAL_CLIENTS: "1",
      XVOIS_JOB_TOKEN: JOB_TOKEN,
      XVOIS_OPERATOR_TOKEN: OPERATOR_TOKEN,
    }),
  });
  browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" });
  ana = await newContext();
  page = watch(await ana.newPage());
});

afterAll(async () => {
  await browser?.close();
  await site?.stop();
  await store?.close();
  await google?.close();
  for (const server of [shop, assistant]) {
    server?.closeAllConnections();
    server?.close();
  }
  await rm(folder, { recursive: true, force: true });
});

beforeEach(() => {
  onTestFailed(async () => {
    for (const open of browser.contexts().flatMap((context) => context.pages())) {
      console.log(open.url(), await open.locator("main").ariaSnapshot({ timeout: 2_000 }).catch(String));
    }
    console.log(site.log().slice(-3_000));
  });
});

describe("from a website to a live agent", () => {
  it("shows the agent of a website before anybody signs in", async () => {
    await page.goto("/");
    await page.getByRole("main").getByRole("link", { name: "Create a Seller Agent", exact: true }).click();
    await page.getByLabel("Website address").fill(shopUrl);
    await page.getByRole("button", { name: "Show my agent" }).click();
    await page.getByRole("heading", { name: "Your agent, before it is live" }).waitFor();
    await page.getByLabel("Your question").fill("When is the workshop open?");
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await page
      .getByTestId("site-answer")
      .getByText(/Monday to Friday/)
      .waitFor();
    await fitsPhone(page, "preview");
    expect(await askAgent("When are you open?")).toMatch(/^404/);
  });

  it("creates the account with a code from the mail box, after a wrong code, and keeps the preview", async () => {
    await page.getByRole("button", { name: "Make this agent yours" }).click();
    await page.waitForURL(/\/signin/);
    await page.getByLabel("Email address").waitFor();
    await fitsPhone(page, "signin");
    const before = await mailCount();
    await page.getByLabel("Email address").fill(ANA);
    await page.getByRole("button", { name: "Email me a code" }).click();
    const code = await codeFor(ANA, before);
    await page.getByLabel("6-digit code").fill(code === "111111" ? "222222" : "111111");
    const submit = page.getByRole("button", { name: "Sign in", exact: true });
    await submit.click({ timeout: 2_000 }).catch(() => undefined);
    await page.getByRole("main").getByRole("alert").first().waitFor();
    await page.getByLabel("6-digit code").fill(code);
    await submit.click({ timeout: 2_000 }).catch(() => undefined);
    await page.waitForURL(({ pathname }) => pathname === `/sites/${DOMAIN}`);
    const [cookie] = await ana.cookies();
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: "Lax", path: "/" });
  });

  it("does not believe an owner without a record, and finds the record by itself", async () => {
    await page.getByRole("heading", { name: "Prove that the domain is yours" }).waitFor();
    // The line is the first choice. It needs https, so this website on the same computer uses the record.
    await page.getByText(/<meta name="xvois-domain-verification" content="[0-9a-f]{48}">/).waitFor();
    await page.getByText("Where is the head of my website?").click();
    await fitsPhone(page, "prove");
    await page.getByText("DNS record", { exact: true }).click();
    await page.getByRole("button", { name: "Check now" }).click();
    await page.getByRole("main").getByRole("alert").first().waitFor();
    const early = await call(page, "POST", `/api/sites/${DOMAIN}/publish`, {});
    expect(early.status).toBe(422);
    const { body } = await call(page, "GET", `/api/sites/${DOMAIN}`);
    await writeFile(dns, JSON.stringify({ [body.claim.dns.name]: [body.claim.dns.value] }));
    // Nobody presses anything here.
    await page.getByRole("heading", { name: "Check what your agent will say" }).waitFor({ timeout: 40_000 });
  });

  it("shows a buyer the public prices of a website without an agent, and says when it refuses", async () => {
    const context = await newContext();
    const buyer = watch(await context.newPage());
    await buyer.goto(`/agents/${DOMAIN}`);
    await buyer.getByRole("heading", { name: "There is no agent here yet" }).waitFor();
    await buyer.getByRole("link", { name: "See the website" }).click();
    await buyer.getByRole("heading", { name: `${DOMAIN} has no agent on XVOIS yet` }).waitFor();
    const search = async (text: string) => {
      await buyer.getByLabel("What do you need?").fill(text);
      await buyer.getByRole("button", { name: "Send message" }).click();
    };
    await search(shopUrl);
    await buyer.getByText("USD 19.00").first().waitFor();
    await buyer.getByText(/^Read on /).waitFor();
    expect(await buyer.getByRole("link", { name: /^Open website/ }).getAttribute("href")).toBe(shopUrl);
    await fitsPhone(buyer, "search");
    // Prices for each piece and for each year keep what they are for, and are not for sale here.
    await search(shopUrl.replace(DOMAIN, CLEANING_DOMAIN));
    await buyer.getByText("from IDR 70,000 per dudukan", { exact: true }).waitFor();
    await buyer.getByText("from IDR 40,000 per m²", { exact: true }).waitFor();
    await buyer.getByText("IDR 4,000,000 per year", { exact: true }).waitFor();
    const found = buyer.getByRole("listitem").filter({ hasText: "Not joined" });
    expect(await found.getByRole("link", { name: /quote|agent|buy/i }).count()).toBe(0);
    await fitsPhone(buyer, "search-units");
    await search(shopUrl.replace(DOMAIN, BLOCKED_DOMAIN));
    await buyer.getByText(/asks programs not to read its prices/).waitFor();
    await search("a bike check");
    await buyer.getByText(/cannot search other websites right now/).waitFor();
    await context.close();
  });

  it("goes live with only what the owner approved", async () => {
    const hosted = page.getByRole("checkbox", { name: "Let XVOIS publish my quote verification key" });
    const boxes = page.getByRole("list", { name: /^(Prices|Pages)$/ }).getByRole("checkbox");
    expect(await boxes.evaluateAll((all) => all.map((box) => (box as HTMLInputElement).checked))).not.toContain(false);
    expect(await hosted.isChecked()).toBe(false);
    await fitsPhone(page, "choose");
    // On a phone the button at the end of the long form is there from the start, and a field never hides below it.
    await page.setViewportSize({ width: 360, height: 740 });
    await page.evaluate(() => scrollTo(0, 0));
    const golive = page.getByRole("button", { name: "Approve and go live" });
    const bottom = await golive.evaluate((button) => button.getBoundingClientRect().bottom);
    expect(bottom).toBeGreaterThan(600);
    expect(bottom).toBeLessThanOrEqual(740);
    const link = page.getByLabel("Buy link for all prices");
    await link.focus();
    const field = await link.boundingBox();
    expect((field?.y ?? 999) + (field?.height ?? 0)).toBeLessThanOrEqual((await golive.boundingBox())?.y ?? 0);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByText("Add what your website does not say").click();
    await page.getByLabel("A fact").fill("Dogs are welcome in the workshop.");
    await page.getByRole("button", { name: "Add fact" }).click();
    await page.getByLabel("Buy link for all prices").fill("http://pay.example/bikes");
    await page.getByRole("button", { name: "Approve and go live" }).click();
    await page.getByText(/starts with https:/).waitFor();
    await page.getByLabel("Buy link for all prices").fill("https://pay.example/bikes");
    await page.getByRole("checkbox", { name: "Let XVOIS publish my quote verification key" }).check();
    await fitsPhone(page, "buy-link");
    await page.getByRole("button", { name: "Save and try it first" }).click();
    await page.getByRole("heading", { name: "Try it, then put it live" }).waitFor();
    await page.getByLabel("Your question").fill("How much is a bike check?");
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await page
      .getByTestId("site-answer")
      .getByText(/19\.00/)
      .first()
      .waitFor();
    expect(await askAgent("How much is a bike check?")).toMatch(/^404/);
    expect(await discoverSellerCard(DOMAIN)).toBeUndefined();
    await page.getByRole("button", { name: "Change what it may say" }).click();
    await page.getByRole("button", { name: "Approve and go live" }).click();
    await page.getByRole("heading", { name: "Your agent is live" }).waitFor();
    await fitsPhone(page, "live");
  });

  it("gives a visitor and another agent the same approved answer, and a signed price", async () => {
    const context = await newContext();
    const visitor = watch(await context.newPage());
    await visitor.goto(`/agents/${DOMAIN}`);
    await visitor.getByRole("heading", { level: 1, name: /Ask Ana/ }).waitFor();
    await visitor.getByText(/Domain proven since/).waitFor();
    await visitor.getByLabel("Your question").fill("How much is a bike check?");
    await visitor.getByRole("button", { name: "Ask", exact: true }).click();
    const answer = visitor.getByTestId("site-answer");
    await answer
      .getByText(/19\.00/)
      .first()
      .waitFor();
    const quoteLink = (await answer.getByRole("link", { name: "Get a signed quote" }).getAttribute("href")) ?? "";
    expect(quoteLink).toMatch(/\/quote\?offer=/);
    await context.route("https://pay.example/**", (route) => route.fulfill({ contentType: "text/html", body: "<h1>Pay here</h1>" }));
    await visitor.getByLabel("Your question").fill("Is tax included for that offer?");
    await visitor.getByRole("button", { name: "Ask", exact: true }).click();
    await visitor.getByText("Tax information for Bike check is unavailable.").waitFor();
    await fitsPhone(visitor, "agent");
    for (const path of [quoteLink, `/agents/${DOMAIN}`, `/agents/${DOMAIN}/quote`]) {
      await visitor.goto(path);
      const [shopTab] = await Promise.all([
        context.waitForEvent("page"),
        visitor.getByRole("link", { name: /^Continue at pay\.example/ }).click(),
      ]);
      await shopTab.getByRole("heading", { name: "Pay here" }).waitFor();
      expect(shopTab.url()).toBe("https://pay.example/bikes");
      await shopTab.close();
    }
    await fitsPhone(visitor, "agent-quote");
    await visitor.getByTestId("get-quote").click();
    await visitor.getByTestId("quote-status").getByText("Verified", { exact: true }).waitFor();
    await visitor.getByText(/authorized XVOIS to publish/).waitFor();
    await visitor.getByTestId("agree").click();
    await visitor.getByTestId("agreement").waitFor();
    expect(await askAgent("How much is a bike check?")).toContain("19.00");
    expect(await askAgent("Are dogs welcome?")).toContain("Dogs are welcome");

    // The list of live sellers is kept for some seconds, and was read just before the agent went live.
    await expect.poll(() => discoverSellerCard(DOMAIN), { timeout: 10_000, interval: 250 }).toBeDefined();
    const card = await discoverSellerCard(DOMAIN);
    if (!card) throw new Error("The published seller was not discoverable in the public AI catalog.");
    const client = await new ClientFactory().createFromUrl(card, "");
    const send = async (data: Record<string, unknown>) => {
      const result = await client.sendMessage(
        SendMessageRequest.fromJSON({
          message: { messageId: crypto.randomUUID(), role: "ROLE_USER", parts: [{ data }] },
        }),
      );
      const content = "parts" in result ? result.parts.find((part) => part.content?.$case === "data")?.content : undefined;
      if (content?.$case !== "data") throw new Error("Expected a structured response from the discovered Seller Agent.");
      return content.value;
    };
    const { offers } = (await send({ action: "list_offers" })) as { offers: Array<{ id: string; title: string }> };
    const offer = offers.find(({ title }) => title === "Bike check");
    if (!offer) throw new Error("The published catalog was missing the owner-approved offer.");
    const quote = quoteSchema.parse((await send({ action: "request_quote", offerId: offer.id })).quote);
    const jwks = await fetch(new URL("jwks.json", card));
    expect(jwks.status).toBe(200);
    const publicKey = findQuotePublicKey(await jwks.json(), quote.signature.keyId);
    expect(publicKey).toBeDefined();
    expect(verifyQuote(quote, { publicKey, expected: { domain: DOMAIN, offerId: offer.id } })).toMatchObject({ valid: true });
    expect(quote.totals.total).toEqual({ amount: 1900, currency: "USD" });
    buyerOfferId = quote.offer.id;
    await context.close();
  });

  it("lets a buyer find the agent by its address and by what it sells", async () => {
    const context = await newContext();
    const buyer = watch(await context.newPage());
    await buyer.goto(`/search?q=${DOMAIN}`);
    await buyer.getByRole("heading", { name: `${DOMAIN} has an agent` }).waitFor();
    await buyer.getByLabel("What do you need?").fill("somebody who checks my bike");
    await buyer.getByRole("button", { name: "Send message" }).click();
    await buyer.getByRole("heading", { name: "With an agent" }).waitFor();
    await buyer.getByRole("link", { name: /^Ask / }).click();
    await buyer.waitForURL(`${site.url}/agents/${DOMAIN}`);
    await context.close();
  });

  it("shows the owner what the agent did, by who asked", async () => {
    const results = async () => (await call(page, "GET", `/api/sites/${DOMAIN}/results`)).body;
    // The browser tells about a click on its own time.
    await expect.poll(async () => (await results()).page.clicks, { timeout: 5_000 }).toBe(3);
    expect(await results()).toMatchObject({ page: { questions: 2, unanswered: 0 }, agent: { questions: 2, quotes: 1, clicks: 0 } });
    await page.goto(`/sites/${DOMAIN}`);
    await page.getByRole("heading", { name: "Your agent is live" }).waitFor();
    // The menu of the agent takes the place of the bar of the public pages, folds, and stays folded.
    expect(await page.getByRole("navigation", { name: "Primary" }).count()).toBe(0);
    await page.getByRole("complementary").getByRole("link", { name: "Your Seller Agents" }).click();
    await page.getByRole("heading", { level: 1, name: "Your Seller Agents" }).waitFor();
    await page
      .getByRole("main")
      .getByRole("link", { name: new RegExp(DOMAIN) })
      .waitFor();
    expect(await page.getByRole("navigation", { name: "Primary" }).count()).toBe(0);
    await fitsPhone(page, "agents");
    await page.goBack();
    await page.getByRole("heading", { name: "Your agent is live" }).waitFor();
    await page.getByRole("button", { name: "Collapse the menu" }).click();
    await page.reload();
    await page.getByRole("button", { name: "Expand the menu" }).click();
    for (const name of ["Prices", "Pages & facts", "Share", "Settings", "Results"]) {
      await page.getByRole("complementary").getByRole("link", { name }).click();
      await page.getByRole("heading", { level: 1, name }).waitFor();
      if (name === "Prices") {
        expect(await page.getByRole("checkbox", { name: "Let XVOIS publish my quote verification key" }).isChecked()).toBe(true);
      }
      if (name === "Share") {
        await page.getByRole("link", { name: "Download the Agent Card" }).waitFor();
        await page.getByText("XVOIS publishes this key with your permission.").waitFor();
      }
      await fitsPhone(page, `menu-${name.split(" ")[0]?.toLowerCase()}`);
    }
    await page.setViewportSize({ width: 360, height: 740 });
    await page.getByRole("button", { name: /open the menu/ }).click();
    await fitsPhone(page, "menu-open");
    await page.setViewportSize({ width: 360, height: 740 });
    if (!(await page.locator("#app-menu").count())) await page.getByRole("button", { name: /open the menu/ }).click();
    await page.locator("#app-menu").getByRole("link", { name: "Results" }).click();
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByRole("row", { name: "Questions 2 2", exact: true }).waitFor();
    await page.getByRole("row", { name: "Buy link opened, about 3 Unknown" }).waitFor();
    await fitsPhone(page, "results");
  });

  it("keeps the session and the agent when the server starts again", async () => {
    await site.stop();
    await site.start();
    expect(await askAgent("How much is a bike check?")).toContain("19.00");
    await page.goto("/sites");
    await page
      .getByRole("link", { name: /Ana.s Bikes|shop\.localhost/ })
      .first()
      .waitFor();
  });

  it("stops saying a price that changed on the website, until the owner approves it", async () => {
    shopIsDown = true;
    const failed = await call(page, "POST", `/api/sites/${DOMAIN}/refresh`, {});
    expect(failed.status).toBe(422);
    expect(await askAgent("How much is a bike check?")).toContain("19.00");
    shopIsDown = false;
    price = "25.00";
    await page.goto(`/sites/${DOMAIN}`);
    await page.getByRole("complementary").getByRole("link", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Update now" }).click();
    await expect.poll(() => askAgent("How much is a bike check?"), { timeout: 10_000, interval: 250 }).not.toContain("19.00");
    expect(await askAgent("How much is a bike check?")).not.toContain("25.00");
    // An owner who comes back later starts from the notice, and the button to press stays in view.
    await page.goto(`/sites/${DOMAIN}`);
    await page.getByRole("button", { name: "Check and approve" }).click();
    await expect
      .poll(() => page.getByRole("button", { name: /^Save/ }).evaluate((save) => save.getBoundingClientRect().bottom <= innerHeight))
      .toBe(true);
    await page
      .getByRole("checkbox", { name: /Bike check/ })
      .first()
      .check();
    await page.getByRole("button", { name: /^Save/ }).click();
    await expect.poll(() => askAgent("How much is a bike check?"), { timeout: 10_000, interval: 250 }).toContain("25.00");
  });
});

describe("an assistant that acts for the owner", () => {
  const verifier = randomBytes(32).toString("base64url");
  let access = "";
  let refresh = "";

  const authorize = (extra: Record<string, string> = {}) =>
    `/oauth/authorize?${new URLSearchParams({
      response_type: "code",
      client_id: `${assistantUrl}/client.json`,
      redirect_uri: `${assistantUrl}/callback`,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      resource: `${site.url}/mcp`,
      scope: "sites:read sites:pause",
      state: "s-1",
      ...extra,
    })}`;
  const token = (form: Record<string, string>) =>
    fetch(`${site.url}/oauth/token`, {
      method: "POST",
      body: new URLSearchParams({ client_id: `${assistantUrl}/client.json`, resource: `${site.url}/mcp`, ...form }),
    });
  const tool = async (name: string, args: Record<string, unknown> = {}, bearer = access) => {
    const response = await fetch(`${site.url}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${bearer}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2025-11-25",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    return `${response.status} ${await response.text()}`;
  };

  it("sends nobody to an address that the assistant did not publish", async () => {
    await page.goto(authorize({ redirect_uri: "https://evil.example/callback" }));
    await page.getByRole("heading", { name: "This request does not work" }).waitFor();
    expect(page.url()).toContain("/oauth/authorize");
    expect(await page.getByRole("button", { name: "Allow" }).count()).toBe(0);
  });

  it("gets rights only from the person, and the code works once", async () => {
    await page.goto(authorize());
    await page.getByText("Test assistant").first().waitFor();
    await page.getByRole("checkbox", { name: new RegExp(DOMAIN) }).waitFor();
    await fitsPhone(page, "consent");
    await page.getByRole("checkbox", { name: new RegExp(DOMAIN) }).check();
    await page.getByRole("button", { name: "Allow" }).click();
    await page.waitForURL(/\/callback\?/);
    const back = new URL(page.url());
    expect(back.searchParams.get("state")).toBe("s-1");
    expect(back.searchParams.get("iss")).toBe(site.url);
    const form = {
      grant_type: "authorization_code",
      code: back.searchParams.get("code") ?? "",
      code_verifier: verifier,
      redirect_uri: `${assistantUrl}/callback`,
    };
    expect((await token({ ...form, code_verifier: randomBytes(32).toString("base64url") })).status).toBe(400);
    const answer = await token(form);
    expect(answer.status).toBe(200);
    const body = (await answer.json()) as { access_token: string; refresh_token: string; scope: string };
    access = body.access_token;
    refresh = body.refresh_token;
    secrets.push(access, refresh, form.code);
    expect(body.scope.split(" ").sort()).toEqual(["sites:pause", "sites:read"]);
  });

  it("reads and pauses the site, and is refused everything else", async () => {
    expect(await tool("list_sites")).toContain(DOMAIN);
    expect(await tool("refresh_site", { domain: DOMAIN })).toMatch(/insufficient_scope|sites:refresh/);
    const headers = { authorization: `Bearer ${access}`, "content-type": "application/json", origin: site.url };
    // The same token at the other agent API, and at the routes of people.
    expect((await fetch(`${site.url}/api/v1/sites`, { headers })).status).toBe(401);
    for (const [method, path] of [
      ["GET", "/api/sites"],
      ["POST", `/api/sites/${DOMAIN}/publish`],
      ["PUT", `/api/sites/${DOMAIN}/content`],
      ["DELETE", `/api/sites/${DOMAIN}`],
      ["POST", "/api/grants/agents"],
      ["DELETE", "/api/account"],
    ] as const) {
      const response = await fetch(`${site.url}${path}`, { method, headers, ...(method === "GET" ? {} : { body: "{}" }) });
      expect([400, 401], `${method} ${path}`).toContain(response.status);
    }
    if (!buyerOfferId) throw new Error("The buyer did not discover an approved offer to test after pausing.");
    expect(await tool("pause_site", { domain: DOMAIN })).toMatch(/^200/);
    await expect.poll(() => askAgent("How much is a bike check?"), { timeout: 10_000, interval: 250 }).toMatch(/^404/);
    await expect.poll(() => discoverSellerCard(DOMAIN), { timeout: 10_000, interval: 250 }).toBeUndefined();
    expect(await askAgent({ action: "request_quote", offerId: buyerOfferId })).toMatch(/^404/);
    await page.goto(`/sites/${DOMAIN}`);
    await page.getByRole("button", { name: "Put it live again" }).click();
    await expect.poll(() => askAgent("How much is a bike check?"), { timeout: 10_000, interval: 250 }).toContain("25.00");
  });

  it("loses its access at once when the owner disconnects it", async () => {
    await page.goto("/account");
    await page.getByRole("button", { name: "Disconnect Test assistant" }).waitFor();
    await fitsPhone(page, "account");
    await page.getByRole("button", { name: "Disconnect Test assistant" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Disconnect" }).click();
    await expect.poll(() => tool("list_sites"), { timeout: 5_000 }).toMatch(/^401/);
    expect((await token({ grant_type: "refresh_token", refresh_token: refresh })).status).toBe(400);
  });
});

describe("other people and other ways in", () => {
  it("hides the site from another account that signs in with Google", async () => {
    const context = await newContext();
    const other = watch(await context.newPage());
    google.person = { sub: "google-budi", email: "budi@gmail.com", email_verified: true, name: "Budi" };
    google.cancel = true;
    await other.goto("/signin?next=/sites");
    await other.getByRole("link", { name: /Google/ }).click();
    await other.waitForURL(/problem=GOOGLE_CANCELLED/);
    google.cancel = false;
    await other.getByRole("link", { name: /Google/ }).click();
    await other.waitForURL(({ pathname }) => pathname === "/sites");
    expect((await call(other, "GET", "/api/sites")).body).toEqual({ sites: [] });
    for (const [method, path, body] of [
      ["GET", `/api/sites/${DOMAIN}`, undefined],
      ["POST", `/api/sites/${DOMAIN}/pause`, {}],
      ["PUT", `/api/sites/${DOMAIN}/content`, { pages: [], offers: [], statements: [] }],
      ["DELETE", `/api/sites/${DOMAIN}`, undefined],
    ] as const) {
      expect((await call(other, method, path, body)).status, `${method} ${path}`).toBe(404);
    }
    expect(await askAgent("How much is a bike check?")).toContain("25.00");
    await context.close();
  });

  it("does not let Google take over the account of the same address without a code", async () => {
    const context = await newContext();
    const thief = watch(await context.newPage());
    google.person = { sub: "google-thief", email: ANA, email_verified: false, name: "Not Ana" };
    await thief.goto("/signin");
    await thief.getByRole("link", { name: /Google/ }).click();
    await thief.waitForURL(/problem=/);
    expect((await call(thief, "GET", "/api/auth/session")).body.account).toBeUndefined();
    await context.close();
  });

  it("refuses changes from another website and never sends people away after signing in", async () => {
    const cookie = (await ana.cookies()).map(({ name, value }) => `${name}=${value}`).join("; ");
    const forged = await fetch(`${site.url}/api/sites/${DOMAIN}/pause`, {
      method: "POST",
      headers: { cookie, origin: "https://evil.example", "content-type": "application/json" },
      body: "{}",
    });
    expect(forged.status).toBe(403);
    expect((await fetch(`${site.url}/api/v1/sites`, { headers: { cookie } })).status).toBe(401);
    const start = await fetch(`${site.url}/api/auth/google/start?next=https://evil.example`, { redirect: "manual" });
    expect(start.headers.get("location")).not.toContain("evil.example");
  });

  it("signs in with a passkey after signing out", async () => {
    const devtools = await ana.newCDPSession(page);
    await devtools.send("WebAuthn.enable");
    await devtools.send("WebAuthn.addVirtualAuthenticator", {
      options: {
        protocol: "ctap2",
        transport: "internal",
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
    await page.goto("/account");
    await page.getByRole("button", { name: "Add a passkey" }).click();
    await page.getByLabel("Name of the passkey").fill("Laptop");
    await page.getByRole("button", { name: "Create passkey" }).click();
    // The help text also says "laptop", so this waits for the news that the server has saved it.
    await page.getByText("Laptop is added.").first().waitFor();
    const old = await ana.cookies();
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    // Signing out opens the home page. Without waiting for it, that navigation stops the next one on a slow machine.
    await page.waitForURL(({ pathname }) => pathname === "/");
    await expect.poll(async () => (await call(page, "GET", "/api/auth/session")).body.account).toBeUndefined();
    // The old cookie value is worth nothing now.
    const header = old.map(({ name, value }) => `${name}=${value}`).join("; ");
    expect((await fetch(`${site.url}/api/sites`, { headers: { cookie: header } })).status).toBe(401);
    await page.goto("/signin?next=/sites");
    await page.getByRole("button", { name: /passkey/i }).click();
    await page.waitForURL(({ pathname }) => pathname === "/sites");
    expect((await call(page, "GET", "/api/auth/session")).body.account.email).toBe(ANA);
  });
});

describe("operation and the end", () => {
  it("serves everybody else while a stranger lets it read a page that is made to freeze it", async () => {
    const trap = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/html" }).end("<div>".repeat(200_000));
    });
    const url = `http://trap.localhost:${await listen(trap)}/`;
    const context = await newContext();
    const stranger = watch(await context.newPage());
    await stranger.goto("/sites/new");
    let done = false;
    const answer = call(stranger, "POST", "/api/sites/previews", { url }).finally(() => {
      done = true;
    });
    let slowest = 0;
    while (!done) {
      const start = performance.now();
      expect((await fetch(`${site.url}/signin`)).status).toBe(200);
      slowest = Math.max(slowest, performance.now() - start);
      await new Promise((next) => setTimeout(next, 100));
    }
    expect((await answer).body.error.code).toBe("FETCH_TIMEOUT");
    expect(slowest).toBeLessThan(2_000);
    trap.closeAllConnections();
    trap.close();
    await context.close();
  });

  it("reports its health and protects its pages", async () => {
    expect(await (await fetch(`${site.url}/api/health`)).json()).toEqual({ status: "ok" });
    for (const path of ["/signin", "/account", "/oauth/authorize", "/sites", `/agents/${DOMAIN}`]) {
      const { headers } = await fetch(`${site.url}${path}`);
      expect(headers.get("content-security-policy"), path).toContain("frame-ancestors 'none'");
      expect(headers.get("x-content-type-options"), path).toBe("nosniff");
    }
  });

  it("does not start on a public address with an aid for tests", async () => {
    const wrong = startSite({
      root: process.cwd(),
      host: "localhost",
      env: () => ({ XVOIS_PUBLIC_URL: "https://xvois.com", XVOIS_MAIL_DIR: mail }),
    });
    await expect(wrong).rejects.toThrow(/XVOIS_MAIL_DIR is for tests/);
  });

  it("runs the daily job and the operator's stop only with their secrets", async () => {
    expect((await operate("/api/internal/daily", OPERATOR_TOKEN)).status).toBe(404);
    expect((await operate("/api/internal/daily", JOB_TOKEN)).status).toBe(200);
    expect((await operate(`/api/internal/sites/${DOMAIN}`, OPERATOR_TOKEN, { action: "stop", reason: "A report" })).status).toBe(200);
    await expect.poll(() => askAgent("How much is a bike check?"), { timeout: 10_000, interval: 250 }).toMatch(/^404/);
    expect((await call(page, "POST", `/api/sites/${DOMAIN}/publish`, {})).status).toBeGreaterThanOrEqual(400);
    expect((await operate(`/api/internal/sites/${DOMAIN}`, OPERATOR_TOKEN, { action: "allow", reason: "Checked" })).status).toBe(200);
  });

  it("leaves the website alone while automatic updates are off, and updates it with one button", async () => {
    const question = "How much is a bike check?";
    const daily = async () => (await operate("/api/internal/daily", JOB_TOKEN)).json();
    const automatic = page.getByRole("switch", { name: "Automatic updates" });
    const isOn = () => automatic.getAttribute("aria-checked");
    const old = price;
    await page.goto(`/sites/${DOMAIN}`);
    await page.getByRole("heading", { name: "Website data" }).waitFor();
    expect(await isOn()).toBe("true");
    // Nothing of the browser itself: a button that also works with the keyboard.
    expect(await page.locator("select").count()).toBe(0);
    await fitsPhone(page, "updates-on");
    await automatic.focus();
    await page.keyboard.press("Space");
    await page.getByText("Automatic updates are off.").waitFor();
    await page.reload();
    await automatic.waitFor();
    expect(await isOn()).toBe("false");
    await fitsPhone(page, "updates-off");

    price = "26.00";
    await makeDailyDue();
    expect(await daily()).toMatchObject({ checked: 1, read: 0, changed: 0, failed: 0 });
    expect(await askAgent(question)).toContain(old);

    await page.getByRole("button", { name: "Update now" }).first().click();
    await page.getByText(/Some content changed/).waitFor();
    await page.getByRole("heading", { level: 1, name: "Prices" }).waitFor();
    // The new price is not said before the owner approves it, and the old one is not said any more.
    await expect.poll(() => askAgent(question), { timeout: 10_000, interval: 250 }).not.toContain(old);
    expect(await askAgent(question)).not.toContain("26.00");
    await page
      .getByRole("checkbox", { name: /Bike check/ })
      .first()
      .check();
    await page.getByRole("button", { name: /^Save/ }).click();
    await expect.poll(() => askAgent(question), { timeout: 10_000, interval: 250 }).toContain("26.00");

    await page.getByRole("complementary").getByRole("link", { name: "Settings" }).click();
    expect(await isOn()).toBe("false");
    await automatic.click();
    await page.getByText("Automatic updates are on.").waitFor();
    expect(await isOn()).toBe("true");
    await makeDailyDue();
    expect(await daily()).toMatchObject({ checked: 1, read: 1, changed: 0, failed: 0 });
  }, 60_000);

  it("holds a changed price after a scheduled check and keeps the approved replacement on the next day", async () => {
    const path = `/api/sites/${DOMAIN}`;
    const before = (await call(page, "GET", path)).body;
    const oldOffer = before.offers.find(({ title }: { title: string }) => title === "Bike check");
    expect(oldOffer?.id).toBeTruthy();
    const requestQuote = (offerId: string) =>
      fetch(`${site.url}/api/quotes`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ seller: DOMAIN, offerId }),
      });
    expect((await requestQuote(oldOffer.id)).status).toBe(200);
    price = "27.00";
    await makeDailyDue();
    const first = await operate("/api/internal/daily", JOB_TOKEN);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ checked: 1, read: 1, changed: 1, unread: 0, failed: 0, more: false });
    expect(site.log()).toContain("sites daily batch completed");
    const after = (await call(page, "GET", path)).body;
    expect(Date.parse(after.readAt)).toBeGreaterThan(Date.parse(before.readAt));
    expect(after.notice).toContain("changed on the website");
    await expect.poll(() => askAgent({ action: "search_offers", query: "Bike check" }), { timeout: 10_000 }).toContain('"matched":0');
    expect((await requestQuote(oldOffer.id)).status).toBeGreaterThanOrEqual(400);
    expect(await (await operate("/api/internal/daily", JOB_TOKEN)).json()).toMatchObject({ checked: 0, read: 0 });

    await page.goto(`/sites/${DOMAIN}`);
    await page.getByRole("button", { name: "Check and approve" }).click();
    await page
      .getByRole("checkbox", { name: /Bike check/ })
      .first()
      .check();
    await page.getByRole("button", { name: /^Save/ }).click();
    await expect.poll(() => askAgent("How much is a bike check?"), { timeout: 10_000, interval: 250 }).toContain("27.00");

    await makeDailyDue();
    const next = await operate("/api/internal/daily", JOB_TOKEN);
    expect(next.status).toBe(200);
    expect(await next.json()).toMatchObject({ checked: 1, read: 1, changed: 0, unread: 0, failed: 0, more: false });
    const refreshed = await requestQuote(oldOffer.id);
    expect(refreshed.status).toBe(200);
    expect(await refreshed.json()).toMatchObject({ quote: { totals: { total: { amount: 2700, currency: "USD" } } } });
  }, 45_000);

  it("publishes a manual price for a blocked website after the owner proves the domain", async () => {
    const owner = await newContext();
    const visitor = await newContext();
    const blockedUrl = new URL(shopUrl);
    blockedUrl.hostname = BLOCKED_DOMAIN;
    const path = `/api/sites/${BLOCKED_DOMAIN}`;
    const card = `${site.url}/agents/${BLOCKED_DOMAIN}/agent-card.json`;
    try {
      const draftPage = watch(await owner.newPage());
      await draftPage.goto("/sites/new");
      await draftPage.getByLabel("Website address").fill(blockedUrl.href);
      await draftPage.getByRole("button", { name: "Show my agent" }).click();
      await draftPage
        .getByRole("alert")
        .getByText(/robots\.txt/)
        .waitFor();
      await draftPage.getByRole("button", { name: "Start without reading" }).click();
      await draftPage.getByText(/write facts and prices yourself/).waitFor();
      await draftPage.getByRole("button", { name: "Make this agent yours" }).click();

      await draftPage.waitForURL(/\/signin/);
      const inbox = "manual@shop.example";
      const before = await mailCount();
      await draftPage.getByLabel("Email address").fill(inbox);
      await draftPage.getByRole("button", { name: "Email me a code" }).click();
      await draftPage.getByLabel("6-digit code").fill(await codeFor(inbox, before));
      await draftPage.getByRole("button", { name: "Sign in", exact: true }).click();
      await draftPage.getByRole("heading", { name: "Prove that the domain is yours" }).waitFor();

      expect((await call(draftPage, "POST", `${path}/publish`, {})).status).toBe(422);
      expect((await fetch(card)).status).toBe(404);
      const { body: draft } = await call(draftPage, "GET", path);
      const proofs = JSON.parse(await readFile(dns, "utf8"));
      await draftPage.getByText("DNS record", { exact: true }).click();
      await writeFile(dns, JSON.stringify({ ...proofs, [draft.claim.dns.name]: [draft.claim.dns.value] }));
      await draftPage.getByRole("heading", { name: "Check what your agent will say" }).waitFor();
      await draftPage.getByText("The website has not been read yet.").waitFor();
      await draftPage.getByLabel("A price for").fill("Chain adjustment");
      await draftPage.getByLabel("Amount", { exact: true }).fill("7.00");
      await draftPage.getByLabel("Currency").fill("USD");
      await draftPage.getByRole("button", { name: "Add price" }).click();
      await draftPage.getByRole("checkbox", { name: "Let XVOIS publish my quote verification key" }).check();
      await draftPage.getByRole("button", { name: "Approve and go live" }).click();
      await draftPage.getByRole("heading", { name: "Your agent is live" }).waitFor();

      const client = await new ClientFactory().createFromUrl(card, "");
      const catalog = await client.sendMessage(
        SendMessageRequest.fromJSON({
          message: { messageId: crypto.randomUUID(), role: "ROLE_USER", parts: [{ data: { action: "list_offers" } }] },
        }),
      );
      if (!("parts" in catalog)) throw new Error("Expected the seller's structured catalog message.");
      const offerList = catalog.parts.find((part) => part.content?.$case === "data")?.content;
      if (offerList?.$case !== "data") throw new Error("Expected structured offers.");
      const { offers } = offerList.value as { offers: Array<{ id: string }> };
      const [listed] = offers;
      if (!listed) throw new Error("The owner-approved price is missing.");
      const checkoutUrl = "https://pay.example/chain-adjustment";
      const checkoutApproval = await call(draftPage, "PUT", `${path}/content`, {
        part: "prices",
        pages: [],
        offers: [],
        statements: [
          { kind: "price", title: "Chain adjustment", amount: 700, currency: "USD", period: "month" },
          { kind: "tax", offerId: listed.id, included: true },
          { kind: "link", offerId: listed.id, to: checkoutUrl },
        ],
      });
      expect(checkoutApproval, checkoutApproval.body?.error?.message).toMatchObject({ status: 200 });
      const result = await client.sendMessage(
        SendMessageRequest.fromJSON({
          message: {
            messageId: crypto.randomUUID(),
            role: "ROLE_USER",
            parts: [{ data: { action: "request_quote", offerId: listed.id } }],
          },
        }),
      );
      if (!("parts" in result)) throw new Error("Expected the seller's structured quote message.");
      const data = result.parts.find((part) => part.content?.$case === "data")?.content;
      if (data?.$case !== "data") throw new Error("Expected a structured quote.");
      const { quote } = data.value as { quote: Record<string, unknown> };
      const { keys } = (await (await fetch(`${site.url}/agents/${BLOCKED_DOMAIN}/keys.json`)).json()) as {
        keys: Array<{ x: string }>;
      };
      const verify = (value: unknown) =>
        verifyQuote(value, { publicKey: keys[0]?.x, expected: { domain: BLOCKED_DOMAIN, offerId: listed.id } }).valid;
      expect(quote).toMatchObject({ priceBasis: "firm", checkoutUrl, totals: { total: { amount: 700, currency: "USD" } } });
      expect(verify(quote)).toBe(true);
      expect(verify({ ...quote, checkoutUrl: "https://other.example/checkout" })).toBe(false);
      const desk = watch(await visitor.newPage());
      await desk.goto(`/agents/${BLOCKED_DOMAIN}/quote`);
      await desk.getByText("Chain adjustment", { exact: true }).first().waitFor();
      await desk.getByTestId("get-quote").click();
      await desk.getByTestId("quote-status").getByText("Verified", { exact: true }).waitFor();
      expect(await desk.getByTestId("quote-total").textContent()).toContain("7.00");
      await visitor.route(checkoutUrl, (route) => route.fulfill({ contentType: "text/html", body: "<h1>Seller checkout</h1>" }));
      const [checkout] = await Promise.all([
        visitor.waitForEvent("page"),
        desk.getByRole("link", { name: /^Continue at pay\.example/ }).click(),
      ]);
      await checkout.getByRole("heading", { name: "Seller checkout" }).waitFor();
      expect(checkout.url()).toBe(checkoutUrl);
      await checkout.close();
      expect((await call(draftPage, "DELETE", path)).status).toBe(200);
      await expect.poll(async () => (await fetch(card)).status, { timeout: 10_000, interval: 250 }).toBe(404);
    } finally {
      await owner.close();
      await visitor.close();
    }
  }, 45_000);

  it("removes the account with its site after a clear question", async () => {
    await page.goto("/account");
    await page.getByRole("button", { name: "Delete account" }).click();
    await page.getByRole("button", { name: "Delete my account" }).click();
    await expect
      .poll(async () => (await call(page, "GET", "/api/auth/session")).body.account, { timeout: 10_000, interval: 250 })
      .toBeUndefined();
    await expect.poll(() => askAgent("How much is a bike check?"), { timeout: 10_000, interval: 250 }).toMatch(/^404/);
  });

  it("left no script error in the pages and no secret in the log", () => {
    expect(problems).toEqual([]);
    for (const secret of secrets) expect(site.log()).not.toContain(secret);
  });
});
