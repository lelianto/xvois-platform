import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { expect, inject, it } from "vitest";
import { SELLER } from "../test/seller-fixture.js";

async function emailCode(recipient: string) {
  const mailDir = inject("voisMailDir");
  const messages = await Promise.all(
    (await readdir(mailDir))
      .filter((name) => name.endsWith(".json"))
      .map(async (name) => JSON.parse(await readFile(join(mailDir, name), "utf8")) as { to: string; text: string }),
  );
  return messages.find(({ to }) => to === recipient)?.text.match(/\b\d{6}\b/)?.[0];
}

it("authorizes a signed offer, completes seller checkout, and returns one sandbox attribution on repeated status reads", async () => {
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" });
  try {
    const context = await browser.newContext({ baseURL: inject("baseUrl") });
    const merchant = inject("ucpMerchantUrl");
    await context.route(`https://${SELLER}/test-payment/**`, async (route) => {
      const response = await route.fetch({ url: new URL(new URL(route.request().url()).pathname, merchant).href });
      await route.fulfill({ response });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    const recipient = `checkout-${randomUUID()}@example.com`;
    await page.goto("/signin?next=/vois");
    await page.getByLabel("Email address").fill(recipient);
    await page.getByRole("button", { name: "Email me a code" }).click();
    const codeField = page.getByLabel("6-digit code");
    await codeField.waitFor();
    let code: string | undefined;
    await expect
      .poll(async () => {
        code = await emailCode(recipient);
        return Boolean(code);
      })
      .toBe(true);
    await codeField.fill(code!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await page.waitForURL("**/vois");

    const published = await context.request.get(`/api/quotes/key?seller=${SELLER}`);
    expect(await published.json()).toMatchObject({ publicKey: inject("sellerKey") });
    const question = `${SELLER} budget Rp400.000`;
    const conversation = page.getByRole("log", { name: "Vois conversation" });
    const submitted = conversation.getByText(question, { exact: true });
    await expect
      .poll(
        async () => {
          if (await submitted.isVisible()) return true;
          await page.getByRole("textbox", { name: "What do you need?" }).fill(question);
          await page.getByRole("button", { name: "Send message" }).click();
          return submitted.isVisible();
        },
        { timeout: 8_000 },
      )
      .toBe(true);
    const prices = page.getByRole("region", { name: "Signed prices" });
    await prices
      .getByText("Verified", { exact: true })
      .first()
      .waitFor()
      .catch(async (error: unknown) => {
        const visibleText = await page.getByRole("log", { name: "Vois conversation" }).allInnerTexts();
        throw new Error(`Vois did not verify the quote. ${visibleText.join("\n")}`, { cause: error });
      });
    await prices.getByText("Authorize a checkout for Rp349.000.", { exact: false }).waitFor();
    expect(await (await context.request.get(`${merchant}/test-inventory`)).json()).toEqual([]);

    const [creation] = await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === "/api/vois/ucp"),
      prices.getByRole("button", { name: "Authorize checkout with AcmeMail" }).click(),
    ]);
    expect(creation.status()).toBe(200);
    const authorization = creation.request().postDataJSON();
    expect(authorization).toMatchObject({ authorize: true, action: "create", seller: SELLER, quote: { offer: { id: "offer_grow" } } });
    const checkout = await creation.json();
    expect(checkout).toMatchObject({ status: "review", amount: 349_000, currency: "IDR" });
    expect(checkout.attribution).toBeUndefined();
    const retry = await context.request.post("/api/vois/ucp", {
      headers: { origin: inject("baseUrl") },
      data: authorization,
    });
    expect(retry.status()).toBe(200);
    expect(await retry.json()).toEqual(checkout);

    const sellerCheckout = page.getByRole("region", { name: "Seller checkout" });
    const [popup] = await Promise.all([
      page.waitForEvent("popup"),
      sellerCheckout.getByRole("link", { name: `Continue on ${SELLER}` }).click(),
    ]);
    await popup.getByRole("button", { name: "Pay in seller sandbox" }).click();
    await popup.getByText("Seller sandbox payment received").waitFor();
    await popup.close();

    const status = (requestId: string) =>
      context.request.post("/api/vois/ucp", {
        headers: { origin: inject("baseUrl") },
        data: {
          action: "status",
          seller: SELLER,
          requestId,
          id: checkout.id,
          amount: checkout.amount,
          currency: checkout.currency,
          statusToken: checkout.statusToken,
        },
      });
    const responses = await Promise.all([status(randomUUID()), status(randomUUID())]);
    for (const response of responses) expect(response.status()).toBe(200);
    const [first, second] = await Promise.all(responses.map((response) => response.json()));
    expect(first).toMatchObject({ status: "confirmed", attribution: { id: expect.any(String), environment: "sandbox" } });
    expect(second).toMatchObject({ status: "confirmed", order: first.order, attribution: first.attribution });
    const inventory = await (await context.request.get(`${merchant}/test-inventory`)).json();
    expect(inventory).toEqual([{ id: checkout.id, quoteId: authorization.quote.quoteId, order: first.order }]);

    const statusText = sellerCheckout.getByText(`Rp349.000 · Order ${first.order}`);
    await expect
      .poll(async () => {
        if (await statusText.isVisible()) return true;
        const check = sellerCheckout.getByRole("button", { name: "Check payment status" });
        if (await check.isVisible()) await check.dispatchEvent("click");
        return statusText.isVisible();
      })
      .toBe(true);
    await page.reload();
    await statusText.waitFor();
  } finally {
    await browser.close();
  }
});
