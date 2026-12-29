import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, chromium, type Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { type SiteServer, startSite } from "./site-server";

const elastic = `<article><div><p>Starter</p><div>$29 / month</div><div>
  <button aria-label="mobile pricing tiers stepper">2,500</button><button aria-label="Increase button">+</button>
  <button aria-label="Decrease button">-</button><p>for up to 2,500 contacts</p><p>and up to 37,500 emails/month</p>
  </div></div></article><script>
  function set(volume, amount, limit) {
    document.querySelector('[aria-label="mobile pricing tiers stepper"]').textContent = volume;
    document.querySelector('article > div > div').textContent = amount;
    document.querySelector('article > div > div:nth-of-type(2) p').textContent = 'for up to ' + volume + ' contacts';
    document.querySelector('article > div > div:nth-of-type(2) p:nth-of-type(2)').textContent = 'and up to ' + limit + ' emails/month';
  }
  document.querySelector('[aria-label="Increase button"]').onclick = () => set('5,000', '$59 / month', '75,000');
  document.querySelector('[aria-label="Decrease button"]').onclick = () => set('2,500', '$29 / month', '37,500');
  </script>`;
const jet = `<article class="pricing__plan-card"><p class="pricing__plan-badge">Starter</p>
  <p>$8.10/month</p><p>Billed annually</p><p>8,000 emails/month</p></article>`;
const configured = `<article><h2>Starter</h2><button id="monthly">Monthly</button>
  <button id="annual">Annual</button><p id="selected">5,000 emails monthly</p><p id="amount">$20/month</p></article>
  <script>document.querySelector('#annual').onclick = () => {
    document.querySelector('#selected').textContent = '5,000 emails billed annually';
    setTimeout(() => document.querySelector('#amount').textContent = '$180/year', 120);
  };</script>`;

const fixtures = createServer((request, response) => {
  if (request.url === "/robots.txt") return void response.writeHead(200, { "content-type": "text/plain" }).end("User-agent: *\nAllow: /");
  const source = request.headers.host?.split(":")[0];
  const path = source === "elasticemail.localhost" ? "/email-marketing-pricing" : "/pricing/";
  if (request.url === "/") {
    return void response.writeHead(200, { "content-type": "text/html" }).end(`<h1>Pricing fixture</h1><a href="${path}">Pricing</a>`);
  }
  if (request.url !== path) return void response.writeHead(404).end();
  const body =
    source === "elasticemail.localhost"
      ? elastic
      : source === "configured-mail.localhost"
        ? configured
        : source === "mailjet.localhost" || source === "another-mail.localhost"
          ? jet
          : "<h2>Lite</h2><p>$ / month</p>";
  response.writeHead(200, { "content-type": "text/html" }).end(`<main><h1>Pricing</h1>${body}</main>`);
});

let folder: string;
let site: SiteServer;
let browser: Browser;
let page: Page;
let port: number;

beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "xvois-pricing-preview-"));
  await new Promise<void>((resolve) => fixtures.listen(0, "127.0.0.1", resolve));
  port = (fixtures.address() as AddressInfo).port;
  site = await startSite({
    root: process.cwd(),
    host: "127.0.0.1",
    env: () => ({
      XVOIS_STORE: "sqlite",
      XVOIS_SQLITE_PATH: join(folder, "store.sqlite"),
      XVOIS_ALLOW_LOOPBACK_SITES: "true",
      XVOIS_PRICING_CALCULATORS: JSON.stringify([
        {
          source: `http://configured-mail.localhost:${port}/pricing/`,
          card: "article",
          plan: "h2",
          price: "#amount",
          selected: "#selected",
          currency: "USD",
          variants: [
            { click: "#monthly", selection: "5,000 emails monthly", quantity: 5000, period: "monthly" },
            { click: "#annual", selection: "5,000 emails billed annually", quantity: 5000, period: "annual" },
          ],
        },
      ]),
    }),
  });
  browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" });
});

afterAll(async () => {
  await browser?.close();
  await site?.stop();
  await new Promise<void>((resolve) => fixtures.close(() => resolve()));
  if (folder) await rm(folder, { recursive: true, force: true });
});

beforeEach(async () => {
  page = await browser.newPage({ baseURL: site.url });
});
afterEach(() => page?.close());

async function preview(host: string) {
  await page.goto("/sites/new");
  await page.getByPlaceholder("yourshop.com").fill(`http://${host}:${port}/`);
  const response = page.waitForResponse((value) => value.url().endsWith("/api/sites/previews") && value.request().method() === "POST");
  await page.getByRole("button", { name: "Show my agent" }).click();
  const created = await response;
  expect(created.ok(), await created.text()).toBe(true);
  return created.json();
}

it("shows two observed Elastic prices with their volume and source and keeps the evidence on reload", async () => {
  const data = await preview("elasticemail.localhost");
  expect(data.pricingEvidence).toEqual([
    expect.objectContaining({ status: "observed", price: { amount: 2900, currency: "USD" }, quantity: 2500 }),
    expect.objectContaining({ status: "observed", price: { amount: 5900, currency: "USD" }, quantity: 5000 }),
  ]);
  expect(data.offers.filter((offer: { approvable: boolean }) => offer.approvable)).toEqual([]);
  await page.getByText("2,500 contacts", { exact: true }).waitFor();
  await page.getByText("USD 59.00 per month", { exact: true }).waitFor();
  await page.goto(`/sites/new?preview=${data.id}`);
  await page.getByText("USD 29.00 per month", { exact: true }).waitFor();
});

it("shows Mailjet's annual billing condition as evidence requiring review", async () => {
  const data = await preview("mailjet.localhost");
  expect(data.pricingEvidence).toEqual([
    expect.objectContaining({ status: "review", reason: "annual_billing", evidence: "$8.10/month · Billed annually" }),
  ]);
  await page.getByText("$8.10/month · Billed annually", { exact: true }).waitFor();
  expect(data.pricingEvidence[0]).not.toHaveProperty("price");
});

it("reports the annual commitment on a discovered pricing page for an unconfigured seller", async () => {
  const data = await preview("another-mail.localhost");
  expect(data.pricingEvidence).toEqual([
    expect.objectContaining({
      status: "review",
      reason: "annual_billing",
      sourceUrl: `http://another-mail.localhost:${port}/pricing/`,
    }),
  ]);
  await page.getByText("$8.10/month · Billed annually", { exact: true }).waitFor();
});

it("reads a separate site's dynamic monthly and annual selector without approving an annual average", async () => {
  const data = await preview("configured-mail.localhost");
  expect(data.pricingEvidence).toEqual([
    expect.objectContaining({ status: "observed", quantity: 5000, price: { amount: 2000, currency: "USD" } }),
    expect.objectContaining({ status: "review", reason: "annual_billing", evidence: "$180/year · 5,000 emails billed annually" }),
  ]);
  await page.getByText("$180/year · 5,000 emails billed annually", { exact: true }).waitFor();
});

it("explains which public page needs review when Campaign Monitor has no amount", async () => {
  const data = await preview("campaignmonitor.localhost");
  expect(data.pricingEvidence).toEqual([
    expect.objectContaining({
      status: "review",
      reason: "price_unavailable",
      sourceUrl: `http://campaignmonitor.localhost:${port}/pricing/`,
    }),
  ]);
  await page.getByText("XVOIS could not confirm a price on the public pricing page.", { exact: true }).waitFor();
});
