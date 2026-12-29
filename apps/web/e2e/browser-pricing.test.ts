import { type Browser, chromium, type Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { readBrowserPrice } from "../lib/server/browser-pricing";

const source = "https://pricing.example.test/";
let browser: Browser;
let page: Page;

beforeAll(async () => {
  browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" });
});
afterAll(() => browser?.close());
beforeEach(async () => {
  page = await browser.newPage();
});
afterEach(() => page?.close());

async function mockPage(update: "eventual" | "never" | "same") {
  await page.route(source, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `
    <article id="starter">
      <h2>Starter</h2>
      <label>Number of contacts <select><option value="2500">2,500</option><option value="5000">5,000</option></select></label>
      <p class="amount">$29 / month</p><p class="volume">for up to 2,500 contacts</p><p class="limit">and up to 37,500 emails/month</p>
    </article>
    <article><h2>Pro</h2><p class="amount">$49 / month</p><p class="volume">for up to 5,000 contacts</p></article>
    <script>
      const picker = document.querySelector('select');
      const volume = document.querySelector('#starter .volume');
      const amount = document.querySelector('#starter .amount');
      const limit = document.querySelector('#starter .limit');
      picker.onchange = () => {
        const large = picker.value === '5000';
        volume.textContent = 'for up to ' + (large ? '5,000' : '2,500') + ' contacts';
        if (${JSON.stringify(update)} === 'eventual') setTimeout(() => {
          amount.textContent = large ? '$45 / month' : '$29 / month';
          limit.textContent = large ? 'and up to 75,000 emails/month' : 'and up to 37,500 emails/month';
        }, 250);
        if (${JSON.stringify(update)} === 'same') limit.textContent = 'and up to 75,000 emails/month';
      };
    </script>`,
    }),
  );
  await page.goto(source);
}

function read(quantity: number, timeoutMs = 3000) {
  const card = page.locator("#starter");
  return readBrowserPrice({
    page,
    card,
    quantity,
    timeoutMs,
    source,
    plan: "Starter",
    currency: "USD",
    unit: "contacts",
    fields: { plan: "h2", price: ".amount", volume: ".volume", terms: ".limit" },
    getSelected: async () => Number(await card.getByLabel("Number of contacts").inputValue()),
    choose: async (volume) => {
      await card.getByLabel("Number of contacts").selectOption(String(volume));
    },
  });
}

it("reads two volumes and waits for the new price after the volume label changes", async () => {
  await mockPage("eventual");
  const first = await read(2500);
  expect(first).toMatchObject({
    status: "observed",
    plan: "Starter",
    quantity: 2500,
    price: { amount: 2900, currency: "USD" },
    billingUnit: "per_month",
  });
  const second = await read(5000);
  expect(second).toMatchObject({
    status: "observed",
    quantity: 5000,
    price: { amount: 4500, currency: "USD" },
    terms: "and up to 75,000 emails/month",
  });
  expect(await read(2500)).toMatchObject({ status: "observed", quantity: 2500, price: { amount: 2900, currency: "USD" } });
});

it("can begin with the higher volume and return to the smaller one in a fresh browser session", async () => {
  await mockPage("eventual");
  expect(await read(5000)).toMatchObject({ status: "observed", quantity: 5000, price: { amount: 4500 } });
  expect(await read(2500)).toMatchObject({ status: "observed", quantity: 2500, price: { amount: 2900 } });
});

it.each(["never", "same"] as const)("withholds an unchanged price with no commit evidence (%s)", async (update) => {
  await mockPage(update);
  const result = await read(5000, 450);
  expect(result).toMatchObject({ status: "review", plan: "Starter", quantity: 5000, reason: "unconfirmed_update" });
  expect(result).not.toHaveProperty("price");
  expect(await read(5000, 150)).toMatchObject({ status: "review", reason: "unconfirmed_update" });
});
