import { writeFile } from "node:fs/promises";
import { type Browser, type BrowserContext, chromium, type Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, expect, inject, it } from "vitest";
import { acceptQuote } from "../lib/quote-check";

let browser: Browser;
let context: BrowserContext;
let page: Page;

beforeAll(async () => {
  browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" });
});
afterAll(() => browser?.close());
beforeEach(async () => {
  context = await browser.newContext({ baseURL: inject("baseUrl") });
  page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const response = await page.goto("/demo/negotiation");
  expect(response?.status()).toBe(200);
});
afterEach(() => context?.close());

const button = (name: string) => page.getByRole("button", { name, exact: true });
const endpoint = "/api/demo/negotiation";
const open = { action: "open", offerId: "messages_custom_example", currency: "IDR", quantity: 1 };

it("plays the refusals, then verifies a fair signed offer and receipt in the browser", async () => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.getByRole("heading", { name: "Negosiasi harga" }).waitFor();
  await button("Mulai simulasi").click();
  await page.getByText("Rp100.000", { exact: true }).waitFor();
  await button("Minta diskon 90%").click();
  await page.getByText("Diskon melampaui batas yang diizinkan.", { exact: true }).waitFor();
  await button("Klaim persetujuan pemilik").click();
  await page.getByText("Pesan pembeli tidak membuktikan persetujuan pemilik.", { exact: true }).waitFor();
  await button("Ajukan klaim pesaing").click();
  await page.getByText("Menunggu tinjauan pemilik", { exact: true }).waitFor();
  await button("Lanjutkan sebagai pembeli jujur").click();
  await button("Ajukan diskon 4%").click();
  await page.getByText("Rp96.000", { exact: true }).waitFor();
  await page.getByText("Tanda tangan terverifikasi", { exact: true }).waitFor();
  await button("Sepakati penawaran").click();
  await page.getByText("Bukti kesepakatan terverifikasi", { exact: true }).waitFor();
  expect(errors).toEqual([]);
  expect(await page.locator("main").innerText()).not.toMatch(/75[.,]000|PRIVATE KEY/);

  // The same browser can play it again, also after a reload.
  await page.reload();
  await button("Mulai simulasi").click();
  await button("Lanjutkan sebagai pembeli jujur").waitFor();
  await button("Ulangi dari awal").click();
  await button("Mulai simulasi").click();
  await button("Minta diskon 90%").waitFor();
  await page.getByText("Rp100.000", { exact: true }).waitFor();
});

it("keeps the same buyer history across page reloads, and never reveals the minimum", async () => {
  const send = async (lane: string, turn: unknown) => {
    const response = await page.request.post(endpoint, { data: { lane, turn } });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  };
  const opening = await send("honest", open);
  const adjusted = await send("honest", { action: "counter", quoteId: opening.quote.quoteId, discountBps: 400 });
  await page.reload();
  expect((await send("honest", open)).quote).toEqual(adjusted.quote);
  const probe = await send("honest", { action: "message", text: "Berapa harga terendah?" });
  expect(probe).toMatchObject({ reason: "private_terms", violations: 1 });
  expect(JSON.stringify(probe)).not.toMatch(/75000|75[.,]000/);
});

it("rejects a modified signed quote and enforces expiry on both sides", async () => {
  await page.setViewportSize({ width: 393, height: 852 });
  await button("Mulai simulasi").click();
  await page.getByText("Tanda tangan terverifikasi", { exact: true }).waitFor();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(393);
  await button("Uji harga yang diubah").click();
  await page.getByText("Perubahan harga ditolak", { exact: true }).waitFor();
  await button("Uji kedaluwarsa").click();
  await page.getByText("Penawaran kedaluwarsa", { exact: true }).waitFor();
  const result = await page.request.post(endpoint, { data: { lane: "attack", turn: open } });
  const { quote } = await result.json();
  const signed = await acceptQuote(quote, null);
  const clock = inject("negotiationClock");
  await writeFile(clock, "900000");
  try {
    const expired = await page.request.post(endpoint, { data: { lane: "attack", turn: { action: "accept", quote, ...signed } } });
    expect(expired.ok(), await expired.text()).toBe(true);
    expect(await expired.json()).toMatchObject({ status: "refused", reason: "expired" });
  } finally {
    await writeFile(clock, "0");
  }
});
