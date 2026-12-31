import { chromium, type Locator } from "playwright-core";
import { expect, inject, it } from "vitest";
import { TEST_KEY_ID } from "../test/seller-fixture";

async function expectMicInside(input: Locator, mic: Locator) {
  const id = await input.getAttribute("id");
  expect(id).toBeTruthy();
  const inside = await mic.evaluate((button, inputId) => {
    const field = inputId && document.getElementById(inputId)?.getBoundingClientRect();
    const icon = button.getBoundingClientRect();
    return Boolean(
      field &&
        icon.left >= field.left + field.width / 2 &&
        icon.right <= field.right + 1 &&
        icon.top >= field.top - 1 &&
        icon.bottom <= field.bottom + 1,
    );
  }, id);
  expect(inside).toBe(true);
}

it("opens Vois as a mobile sheet from buyer navigation and restores focus when swiped away", async () => {
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" });
  try {
    const page = await browser.newPage({
      baseURL: inject("baseUrl"),
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      reducedMotion: "reduce",
    });
    page.setDefaultTimeout(5_000);
    await page.goto("/");
    const navigation = page.getByRole("navigation", { name: "Buyer navigation" });
    expect(await navigation.getByRole("link", { name: "Home" }).getAttribute("aria-current")).toBe("page");
    expect(await navigation.getByRole("link", { name: "Seller directory" }).getAttribute("href")).toBe("/agents");
    const launch = navigation.getByRole("button", { name: "Open Vois" });
    expect(await page.getByRole("button", { name: "Open Vois" }).count()).toBe(1);
    await launch.click();

    const sheet = page.getByRole("dialog", { name: "Vois" });
    expect(await sheet.getAttribute("aria-modal")).toBe("true");
    const sheetBox = await sheet.boundingBox();
    expect(sheetBox).toMatchObject({ x: 0, width: 390 });
    expect((sheetBox?.y ?? 0) + (sheetBox?.height ?? 0)).toBe(844);
    expect(await page.locator("main").evaluate((node) => Boolean(node.closest("[inert]")))).toBe(true);

    const handle = await sheet.locator("[data-vois-sheet-handle]").boundingBox();
    if (!handle) throw new Error("The bottom sheet handle is missing.");
    const x = handle.x + handle.width / 2;
    const y = handle.y + handle.height / 2;
    const touch = await page.context().newCDPSession(page);
    await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (const offset of [20, 45, 75, 100]) {
      await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + offset }] });
    }
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await sheet.waitFor({ state: "hidden" });
    await expect.poll(() => launch.evaluate((element) => element === document.activeElement)).toBe(true);

    await page.goto("/vois");
    expect(await navigation.count()).toBe(0);
    expect(await page.getByRole("textbox", { name: "What do you need?" }).isVisible()).toBe(true);
  } finally {
    await browser.close();
  }
});

it("keeps seller checkout status in the mobile thread while the buyer continues the conversation", async () => {
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" });
  try {
    const context = await browser.newContext({ baseURL: inject("baseUrl"), viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    const seller = "acmemail.example";
    const id = "seller-checkout-test";
    const href = `https://${seller}/checkout/${id}`;
    await context.route(href, (route) => route.fulfill({ body: "<h1>Seller checkout test fixture</h1>", contentType: "text/html" }));
    await page.route("**/api/quotes/key?seller=acmemail.example", (route) =>
      route.fulfill({ json: { keyId: TEST_KEY_ID, from: "seller", publicKey: inject("sellerKey") } }),
    );
    let confirmed = false;
    const requests: Array<{ action: string; requestId: string; authorize?: boolean; id?: string; statusToken?: string }> = [];
    await page.route("**/api/vois/ucp", async (route) => {
      const body = route.request().postDataJSON();
      requests.push(body);
      if (requests.length === 1) {
        await route.fulfill({ status: 502, json: { error: "The seller checkout is unavailable. Try again shortly." } });
        return;
      }
      const total = body.quote?.totals.total ?? { amount: body.amount, currency: body.currency };
      const status = body.action === "create" ? "review" : confirmed ? "confirmed" : "pending";
      await route.fulfill({
        json: { id, ...total, status, statusToken: "t".repeat(43), ...(confirmed ? { order: "order-fixture" } : { href }) },
      });
    });
    await page.goto("/vois");
    const field = page.getByRole("textbox", { name: "What do you need?" });
    const send = page.getByRole("button", { name: "Send message" });
    await field.fill("acmemail.example budget Rp400.000");
    await send.click();
    await page.getByRole("button", { name: "Authorize checkout with AcmeMail" }).click();
    await page
      .getByRole("alert")
      .getByText(/seller checkout is unavailable/)
      .waitFor();
    await page.reload();
    await page.getByRole("button", { name: "Retry checkout with AcmeMail" }).click({ timeout: 5_000 });
    expect(await page.getByRole("button", { name: "Authorize checkout with AcmeMail" }).count()).toBe(0);
    const checkout = page.getByLabel("Seller checkout");
    const [popup] = await Promise.all([page.waitForEvent("popup"), checkout.getByRole("link", { name: `Continue on ${seller}` }).click()]);
    await popup.waitForURL(href);
    await popup.close();
    await checkout.getByRole("button", { name: "Check payment status" }).click();
    await checkout.getByText("AcmeMail is waiting for payment confirmation.").waitFor();

    await field.fill("maksimal Rp80.000");
    await send.click();
    await page.getByRole("heading", { name: /No listed prices within your limit/ }).waitFor();
    await page.reload();
    await page.getByRole("heading", { name: /No listed prices within your limit/ }).waitFor();
    await checkout.getByText("AcmeMail is waiting for payment confirmation.").waitFor({ timeout: 5_000 });
    confirmed = true;
    await checkout.getByRole("button", { name: "Check payment status" }).click();
    await checkout.getByText("AcmeMail confirmed the order.").waitFor();
    await page.reload();
    await checkout.getByText(/Order order-fixture/).waitFor({ timeout: 5_000 });
    const creates = requests.filter(({ action }) => action === "create");
    expect(creates).toHaveLength(2);
    expect(creates.map(({ authorize }) => authorize)).toEqual([true, true]);
    expect(creates[1].requestId).toBe(creates[0].requestId);
    expect(requests.at(-1)).toMatchObject({ action: "status", id, statusToken: "t".repeat(43) });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  } finally {
    await browser.close();
  }
});

it("opens the same Vois popup from the hero and mascot, then hands off one search", async () => {
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" });
  let releaseNavigation!: () => void;
  let releaseQuote!: () => void;
  const navigation = new Promise<void>((resolve) => {
    releaseNavigation = resolve;
  });
  const quoting = new Promise<void>((resolve) => {
    releaseQuote = resolve;
  });
  try {
    const page = await browser.newPage({ baseURL: inject("baseUrl"), viewport: { width: 1280, height: 800 } });
    page.setDefaultTimeout(8_000);
    await page.route(
      (url) => url.pathname === "/vois",
      async (route) => {
        await navigation;
        await route.continue();
      },
    );
    await page.route("**/api/quotes", async (route) => {
      await quoting;
      await route.continue();
    });
    await page.route("**/api/quotes/key?seller=acmemail.example", (route) =>
      route.fulfill({ json: { keyId: TEST_KEY_ID, from: "seller", publicKey: inject("sellerKey") } }),
    );
    const searches: unknown[] = [];
    const assistantCalls: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (path === "/api/search") searches.push(request.postDataJSON());
      if (path === "/api/vois/shop") assistantCalls.push(path);
    });
    await page.goto("/");
    const siteHeader = page.getByRole("banner");
    await siteHeader.getByRole("navigation", { name: "Primary" }).waitFor();
    const headerLayout = (header: Locator) =>
      header.locator('[data-slot="page-container"]').evaluate((container) => {
        const style = getComputedStyle(container);
        return [style.maxWidth, style.paddingInlineStart, style.height];
      });
    const siteLayout = await headerLayout(siteHeader);
    const network = page.locator('[data-home-visual="network"]');
    await expect.poll(() => network.getAttribute("data-moves")).toBe("true");
    await page.getByRole("button", { name: "Open Vois" }).click();
    const corner = page.getByRole("dialog", { name: "Vois" });
    await corner.getByRole("button", { name: "Close Vois" }).click();
    await corner.waitFor({ state: "hidden" });
    const hero = page.getByRole("link", { name: "Find sellers with Vois" });
    const [heroBox, networkBox] = await Promise.all([hero.boundingBox(), network.boundingBox()]);
    expect(heroBox && networkBox && networkBox.x >= heroBox.x + heroBox.width).toBe(true);
    await hero.click();
    await corner.waitFor();
    expect(new URL(page.url()).pathname).toBe("/");
    expect(await page.getByRole("dialog", { name: "Vois" }).count()).toBe(1);
    await corner.press("Escape");
    await corner.waitFor({ state: "hidden" });
    await expect.poll(() => hero.evaluate((element) => document.activeElement === element)).toBe(true);
    await hero.click();
    const message = corner.getByRole("textbox", { name: "Message Vois" });
    await expectMicInside(message, corner.getByRole("button", { name: "Use voice" }));
    await message.fill("acmemail.example budget Rp150.000");
    await corner.getByRole("button", { name: "Send" }).click();
    await expect.poll(() => corner.boundingBox()).toEqual({ x: 0, y: 0, width: 1280, height: 800 });
    releaseNavigation();
    await page.waitForURL(/\/vois(?:\?|$)/);
    await page.getByRole("heading", { level: 1, name: "Vois" }).waitFor();
    const conversation = page.getByRole("log", { name: "Vois conversation" });
    await conversation.getByText("acmemail.example budget Rp150.000", { exact: true }).waitFor();
    expect(await page.getByRole("navigation", { name: "Primary" }).count()).toBe(0);
    expect(await page.getByRole("contentinfo").count()).toBe(0);
    const chatTitle = page.getByRole("heading", { level: 1, name: "Vois" });
    const chatHeader = chatTitle.locator("xpath=ancestor::header");
    expect(await chatTitle.locator('img[src*="xvois-symbol"]').isVisible()).toBe(true);
    expect(await headerLayout(chatHeader)).toEqual(siteLayout);
    expect(await chatHeader.evaluate((header) => getComputedStyle(header).borderBottomWidth)).toBe("0px");
    const composer = page.getByRole("form", { name: "Message Vois" });
    await expectMicInside(page.getByRole("textbox", { name: "What do you need?" }), page.getByRole("button", { name: "Use voice" }));
    const prices = page.getByRole("region", { name: "Signed prices" });
    await prices.getByText("Requesting quote…", { exact: true }).waitFor();
    releaseQuote();
    await prices.getByText("Verified", { exact: true }).waitFor();
    const avatar = await conversation.locator("[data-vois-avatar]").boundingBox();
    const reply = await prices.boundingBox();
    const composerFrame = await page.locator("[data-vois-composer]").boundingBox();
    expect(avatar && reply && avatar.x + avatar.width <= reply.x).toBe(true);
    expect(reply?.x).toBe(composerFrame?.x);
    expect(reply?.width).toBe(composerFrame?.width);
    const composerPosition = await composer.boundingBox();
    expect(composerPosition && composerPosition.y + composerPosition.height <= 800).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(800);
    expect(searches).toEqual([{ text: "acmemail.example", budget: { amount: 150_000, currency: "IDR", billingUnit: "once" } }]);
    expect(assistantCalls).toEqual([]);
    expect(await prices.getByRole("link", { name: "Continue with AcmeMail" }).getAttribute("href")).toBe(
      "/agents/acmemail.example/quote?offer=offer_start",
    );

    await page.getByLabel("What do you need?").fill("Cari yang lebih murah");
    await page.getByRole("button", { name: "Send message" }).click();
    await page.getByRole("heading", { name: /No listed prices within your limit/ }).waitFor();
    expect(searches).toHaveLength(2);
    expect(searches[1]).toEqual({ text: "acmemail.example", budget: { amount: 98_999, currency: "IDR", billingUnit: "once" } });
    await page.getByLabel("What do you need?").fill("budget saya cuma 80000");
    await page.getByRole("button", { name: "Send message" }).click();
    await page.getByRole("heading", { name: /No listed prices within your limit/ }).waitFor();
    expect(searches[2]).toEqual({ text: "acmemail.example", budget: { amount: 80_000, currency: "IDR", billingUnit: "once" } });
    expect(await conversation.getByText("Cari yang lebih murah", { exact: true }).count()).toBe(1);
    expect(await conversation.getByText("acmemail.example budget Rp150.000", { exact: true }).count()).toBe(1);
  } finally {
    releaseNavigation();
    releaseQuote();
    await browser.close();
  }
});

it("shows only joined sellers in the human directory and preserves agent discovery as JSON", async () => {
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" });
  try {
    const page = await browser.newPage({ baseURL: inject("baseUrl") });
    page.setDefaultTimeout(8_000);
    await page.goto("/");
    await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Seller directory" }).click();
    await page.waitForURL("**/agents");
    await page.getByRole("heading", { level: 1, name: "Seller directory" }).waitFor();
    await page.getByRole("main").getByRole("link", { name: "AcmeMail" }).waitFor();
    const response = await page.request.get("/agents", { headers: { Accept: "application/json" } });
    expect(response.headers()["content-type"]).toContain("application/json");
    expect(response.headers().vary?.toLowerCase()).toContain("accept");
    const body = await response.json();
    expect(body.agents).toHaveLength(2);
    expect(body.agents[0]).toMatchObject({ domain: "acmemail.example", endpoint: expect.stringContaining("/agents/acmemail.example/a2a") });
  } finally {
    await browser.close();
  }
});
