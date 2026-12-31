import { type Browser, type BrowserContext, chromium, type Page, type Request, type Route } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { offer, PARTNER_MANIFEST, PARTNER_NETWORK, PARTNER_OFFERS } from "../test/agent/fixtures.js";

const KEY = "0123456789abcdef0123456789abcdef-test-key";
const PARTNER = "https://acmemail.example";
const DEEPSEEK = "https://api.deepseek.com/chat/completions";
const KEY_CHECK = "https://api.deepseek.com/models";
const FRESH = new Date(Date.now() + 30 * 86_400_000).toISOString();
const PARTNER_FILES: Record<string, unknown> = {
  "/agent-manifest.json": PARTNER_MANIFEST,
  "/acmemail_example.network.json": PARTNER_NETWORK,
  "/.well-known/xvois-offers.json": {
    ...PARTNER_OFFERS,
    offers: [offer({ validUntil: FRESH }), offer({ id: "old", title: "Old plan", validUntil: "2026-01-01T00:00:00.000Z" })],
  },
};

type Reply = { text: string } | { tool: string; args?: Record<string, unknown> };
interface SentToModel {
  headers: Record<string, string>;
  body: { model: string; messages: Array<{ role: string; content: string | null }>; tools?: Array<{ function: { name: string } }> };
}

let browser: Browser;
let context: BrowserContext;
let page: Page;
let requests: Request[];
let problems: string[];
let toModel: SentToModel[];
let keyChecks: string[];
let script: Reply[];
let partnerFiles: Record<string, unknown> | null;

/** Plays the model from the script. No request leaves this computer. It accepts every key. */
async function answerAsModel(route: Route): Promise<void> {
  const request = route.request();
  if (request.method() === "GET") {
    keyChecks.push(request.url());
    return route.fulfill({ json: { data: [] }, headers: { "access-control-allow-origin": "*" } });
  }
  toModel.push({ headers: await request.allHeaders(), body: request.postDataJSON() });
  const reply = script.shift() ?? { text: "The script has ended." };
  const message =
    "text" in reply
      ? { content: reply.text }
      : {
          content: null,
          tool_calls: [
            { id: `c${toModel.length}`, type: "function", function: { name: reply.tool, arguments: JSON.stringify(reply.args ?? {}) } },
          ],
        };
  await route.fulfill({ json: { choices: [{ message }] }, headers: { "access-control-allow-origin": "*" } });
}

async function answerAsPartner(route: Route): Promise<void> {
  const file = partnerFiles?.[new URL(route.request().url()).pathname];
  if (file === undefined) await route.fulfill({ status: 404, contentType: "text/html", body: "Not found" });
  else await route.fulfill({ json: file, headers: { "access-control-allow-origin": "*" } });
}

const partnerRequests = () => requests.filter((request) => request.url().startsWith(PARTNER));
const dialog = () => page.getByRole("dialog", { name: /^Contact/ });
const chat = () => page.getByRole("dialog", { name: "Chat with XVOIS" });
const card = () => page.locator("section[data-agent-chat]");

/** The parts of the three agent files that a partner changes. */
interface AgentFile {
  allowed_peers: string[];
  networks: { xvois_com: Record<string, string> };
  link_labels?: Record<string, string>;
  tools: Array<{ tools: string[] }>;
}

/** Links a partner on the site itself: in its agent files, and in the policy that lets the page contact the partner. */
async function linkPartner(): Promise<void> {
  const change = (path: string, edit: (file: AgentFile) => void) =>
    context.route(`${inject("baseUrl")}${path}`, async (route) => {
      const file = await (await route.fetch()).json();
      edit(file);
      await route.fulfill({ json: file });
    });
  const address = `${PARTNER}/acmemail_example`;
  await change("/agent-manifest.json", (file) => file.allowed_peers.push(PARTNER));
  await change("/links.json", (file) => {
    file.networks.xvois_com.acmemail = address;
  });
  await change("/xvois_com.network.json", (file) => {
    file.link_labels = { [address]: "AcmeMail" };
    file.tools[0]?.tools.push(address);
  });
  await context.route(`${inject("baseUrl")}/`, async (route) => {
    const response = await route.fetch();
    const headers = response.headers();
    const policy = headers["content-security-policy"]?.replace("connect-src 'self'", `connect-src 'self' ${PARTNER}`);
    await route.fulfill({ response, headers: { ...headers, "content-security-policy": policy ?? "" } });
  });
  requests = [];
  await page.goto("/");
  await page.locator("#agent-chat").scrollIntoViewIfNeeded();
  await page.getByRole("button", { name: /Show AcmeMail's prices/ }).waitFor();
}

async function saveKey(): Promise<void> {
  await page.locator('[data-agent-check="key"]').fill(KEY);
  await page.locator('[data-agent-check="key-save"]').click();
}

async function ask(question: string): Promise<void> {
  await page.locator('[data-agent-check="input"]').fill(question);
  await page.locator('[data-agent-check="send"]').click();
}

beforeAll(async () => {
  browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" });
});

afterAll(async () => {
  await browser?.close();
});

beforeEach(async () => {
  requests = [];
  problems = [];
  toModel = [];
  keyChecks = [];
  script = [];
  partnerFiles = PARTNER_FILES;
  context = await browser.newContext({ baseURL: inject("baseUrl"), viewport: { width: 1280, height: 800 } });
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
  await context.route("https://api.deepseek.com/**", answerAsModel);
  await context.route("https://acmemail.example/**", answerAsPartner);
  page = await context.newPage();
  page.setDefaultTimeout(8_000);
  page.on("request", (request) => requests.push(request));
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  await page.goto("/");
});

afterEach(async () => {
  await context.close();
});

describe("home page", () => {
  it("reveals cards once, staggering numbered steps and honoring reduced motion", async () => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const steps = page.locator("#agents-talk [data-home-card-sequence] > li");
    const first = steps.first();
    await expect.poll(() => first.getAttribute("data-home-reveal")).toBe("waiting");
    expect(await first.evaluate((card) => getComputedStyle(card).opacity)).toBe("0");

    await first.scrollIntoViewIfNeeded();
    await expect
      .poll(() => steps.evaluateAll((cards) => cards.map((card) => card.getAttribute("data-home-reveal"))))
      .toEqual(Array(5).fill("visible"));
    const delays = await steps.evaluateAll((cards) => cards.map((card) => getComputedStyle(card).animationDelay));
    expect(delays).toEqual(["0s", "0.08s", "0.16s", "0.24s", "0.32s"]);
    await expect.poll(() => first.evaluate((card) => getComputedStyle(card).opacity)).toBe("1");

    await page.evaluate(() => window.scrollTo(0, 0));
    await first.scrollIntoViewIfNeeded();
    expect(await first.evaluate((card) => card.getAnimations().length)).toBe(0);

    await page.emulateMedia({ reducedMotion: "reduce" });
    const example = page.locator("#where-it-fits [data-home-card]").first();
    await expect.poll(() => example.evaluate((card) => getComputedStyle(card).opacity)).toBe("1");
    expect(await example.evaluate((card) => getComputedStyle(card).animationName)).toBe("none");
  });

  it("greets the visitor before loading the off-screen agent chat and its network", async () => {
    const logo = page.getByRole("banner").locator("img");
    await expect
      .poll(() => logo.evaluate((image) => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0))
      .toBe(true);
    expect(new URL((await logo.getAttribute("src")) ?? "", inject("baseUrl")).pathname).toBe("/_next/image");
    await page.waitForLoadState("networkidle");
    expect(requests.some((request) => request.url().endsWith("/xvois_com.network.json"))).toBe(false);
    // The checker of the challenge looks for the chat without scrolling, and skips what is transparent.
    await page.locator('[data-home-reveal="waiting"]').first().waitFor({ state: "attached" });
    expect(
      await page
        .locator('[data-agent-check="key"]')
        .evaluate((field) => field.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })),
    ).toBe(true);

    const network = page.waitForResponse(/\/xvois_com\.network\.json$/);
    await page.locator("#agent-chat").scrollIntoViewIfNeeded();
    expect((await network).ok()).toBe(true);
    await page.locator('[data-agent-check="key"]').waitFor();
  });

  it("keeps the header borderless and close to the hero, then narrows it without moving the page", async () => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const header = page.getByRole("banner");
    const bar = header.locator('[data-slot="page-container"]');
    const hero = page.locator('main > [data-slot="page-container"]').first();
    expect(await header.evaluate((node) => getComputedStyle(node).borderBottomWidth)).toBe("0px");
    expect(await hero.evaluate((node) => getComputedStyle(node).paddingTop)).toBe("16px");

    const start = await bar.boundingBox();
    expect(start).not.toBeNull();
    if (!start) throw new Error("The header bar is missing.");
    const heroTop = () => hero.evaluate((node) => node.getBoundingClientRect().top + scrollY);
    const originalTop = await heroTop();
    await page.evaluate(() => scrollTo(0, 320));
    await expect.poll(async () => (await bar.boundingBox())?.width ?? start.width).toBeLessThan(start.width);
    expect(await bar.boundingBox()).toMatchObject({ y: 0, height: start.height });
    expect(await heroTop()).toBe(originalTop);

    await page.evaluate(() => scrollTo(0, 0));
    await expect.poll(async () => (await bar.boundingBox())?.width).toBe(start.width);
  });

  it("shows the marked chat controls and one buyer entry point, with no script or CSP errors", async () => {
    for (const mark of ["key", "key-save"]) {
      expect(await page.locator(`[data-agent-check="${mark}"]`).isVisible(), mark).toBe(true);
    }
    await saveKey();
    for (const mark of ["input", "send"]) await page.locator(`[data-agent-check="${mark}"]`).waitFor();
    await chat().getByRole("button", { name: "Close" }).click();
    await chat().waitFor({ state: "detached" });
    expect(await page.getByRole("heading", { level: 1 }).textContent()).toBe("Commerce for the Agentic Web");
    expect(await page.locator('a[href="/provider"], a[href="/actions"]').count()).toBe(0);
    expect(await page.locator('a[href="/quote-desk"], a[href="/compare"]').count()).toBe(0);
    await page.getByRole("link", { name: "Find sellers with Vois" }).click();
    const vois = page.getByRole("dialog", { name: "Vois" });
    await vois.getByLabel("Message Vois").fill("acmemail.example");
    await vois.getByRole("button", { name: "Send" }).click();
    await page.getByRole("heading", { name: "Vois", exact: true }).waitFor();
    await page.getByRole("link", { name: "Get a signed quote for Start", exact: true }).click();
    await page.getByTestId("get-quote").waitFor();
    expect(problems).toEqual([]);
  });

  it("contacts no other site before the visitor does something", () => {
    expect(requests.filter((request) => !request.url().startsWith(inject("baseUrl")))).toEqual([]);
  });

  it("keeps the hero actions and budget cards readable on phones with reduced motion", async () => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.reload();
    await page.setViewportSize({ width: 360, height: 740 });
    const scene = page.locator('[data-home-visual="budget-search"]');
    await scene.scrollIntoViewIfNeeded();
    const heroLinks = page.locator("main > :first-child a");
    expect(await heroLinks.allTextContents()).toEqual(["Find sellers with Vois", "Create a Seller Agent", "Connect your own Buyer Agent"]);
    expect(await heroLinks.nth(1).getAttribute("href")).toBe("/sites/new");
    expect(await heroLinks.nth(2).getAttribute("href")).toBe("/developers/buyer-setup");
    const boxes = () => heroLinks.evaluateAll((links) => links.map((link) => link.getBoundingClientRect().toJSON()));
    const [first, second, third] = await boxes();
    expect(first.width).toBeCloseTo(second.width, 0);
    expect(second.width).toBeCloseTo(third.width, 0);
    expect(second.top).toBeGreaterThanOrEqual(first.bottom);
    expect(third.top).toBeGreaterThanOrEqual(second.bottom);
    await page.setViewportSize({ width: 1440, height: 900 });
    const [primary, seller, buyer] = await boxes();
    expect(seller.top).toBeCloseTo(buyer.top, 0);
    expect(seller.width).toBeCloseTo(buyer.width, 0);
    expect(primary.width).toBeGreaterThan(seller.width + buyer.width);
    await page.setViewportSize({ width: 360, height: 740 });
    expect(await scene.getByRole("group", { name: "Budget search scenarios" }).getByRole("button").count()).toBe(3);
    await scene.getByRole("button", { name: "Hotel", exact: true }).click();
    expect(await scene.getByText("Hotel B has no room available").isVisible()).toBe(true);
    expect(await scene.getAttribute("data-moves")).toBeNull();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    expect(problems).toEqual([]);
  });

  it("explains the limits of onboarding, budget search and signed quotes", async () => {
    const onboarding = page.locator("#how-it-works");
    const search = page.locator("#search");
    const quotes = page.locator("#agents-talk");
    expect(await onboarding.textContent()).toContain("add prices we could not find");
    expect(await page.getByRole("link", { name: "Find sellers with Vois" }).getAttribute("href")).toBe("/vois");
    expect(await search.textContent()).toContain("before separately charged tax and fees");
    expect(await quotes.textContent()).toContain("an estimate");
    const change = page.getByText("What happens when I change a price?", { exact: true });
    const changeAnswer = page.getByText(/After XVOIS detects a price change/);
    const stopAnswer = page.getByText(/Pause or remove it from your dashboard/);
    await change.click();
    await changeAnswer.waitFor({ state: "visible" });
    await page.getByText("Can I stop my agent?", { exact: true }).click();
    await stopAnswer.waitFor({ state: "visible" });
    const priceQuestion = page.locator("#questions summary").filter({ hasText: "What happens when I change a price?" });
    await priceQuestion.press("Enter");
    await changeAnswer.waitFor({ state: "hidden" });
    expect(await stopAnswer.isVisible()).toBe(true);
  });

  it("runs the published agent, which calls a real tool", async () => {
    script = [{ tool: "list_published_offers" }, { text: "XVOIS has no offers yet." }];
    await saveKey();
    await ask("What do you sell?");
    expect(await page.getByTestId("agent-answer").textContent()).toContain("XVOIS has no offers yet.");
    expect(toModel[0]?.body.model).toBe("deepseek-flash");
    expect(toModel[0]?.body.messages[0]?.content).toContain("You are the assistant for XVOIS");
    expect(toModel[0]?.body.tools?.map((tool) => tool.function.name)).toContain("list_published_offers");
    expect(JSON.parse(String(toModel[1]?.body.messages.at(-1)?.content))).toEqual({ site: "https://xvois.com", offers: [] });
    expect(await page.getByText("Read this site's published offers: none").isVisible()).toBe(true);
    expect(problems).toEqual([]);
  });

  it("lets the agent read the home page without the visitor's chat", async () => {
    script = [{ tool: "read_site_overview" }, { text: "It publishes prices for agents." }];
    await saveKey();
    await ask("What does XVOIS do? marker-4711");
    await page.getByTestId("agent-answer").waitFor();
    const result = String(toModel[1]?.body.messages.at(-1)?.content);
    expect(result).toContain("Commerce for the Agentic Web");
    expect(result).not.toContain("marker-4711");
  });

  it("sends the key only to the chosen provider and stores it nowhere", async () => {
    await linkPartner();
    script = [{ tool: "acmemail_example", args: { request: "Prices?" } }, { text: "Start is IDR 99,000." }, { text: "Done." }];
    await saveKey();
    await ask("What does AcmeMail charge?");
    await dialog().getByRole("button", { name: "Allow once" }).click();
    await page.getByTestId("agent-answer").waitFor();
    expect(toModel).toHaveLength(3);
    for (const request of requests) {
      const sent = JSON.stringify([request.url(), await request.allHeaders(), request.postData()]);
      if (request.url() === DEEPSEEK || request.url() === KEY_CHECK)
        expect((await request.allHeaders()).authorization).toBe(`Bearer ${KEY}`);
      else expect(sent, request.url()).not.toContain(KEY);
    }
    for (const { body } of toModel) expect(JSON.stringify(body)).not.toContain(KEY);
    const kept = await page.evaluate(() =>
      JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie, location.href, document.documentElement.outerHTML]),
    );
    expect(kept).not.toContain(KEY);
    await page.reload();
    expect(await page.locator('[data-agent-check="key"]').inputValue()).toBe("");
  });

  it("does not open the chat with a key that the provider refuses", async () => {
    const refusal = { status: 401, json: { error: { message: `Invalid key ${KEY}` } }, headers: { "access-control-allow-origin": "*" } };
    await context.route(KEY_CHECK, (route) => route.fulfill(refusal));
    await saveKey();
    const feedback = page.getByRole("alert").filter({ hasText: "DeepSeek did not accept this key" });
    await feedback.waitFor();
    expect(await feedback.textContent()).not.toContain(KEY);
    expect(await chat().count()).toBe(0);
  });

  it("offers another key in the chat when the first one stops working, and keeps the question", async () => {
    await saveKey();
    const refusal = { status: 401, json: { error: { message: `Invalid key ${KEY}` } }, headers: { "access-control-allow-origin": "*" } };
    await context.route(DEEPSEEK, (route) => route.fulfill(refusal), { times: 1 });
    await ask("What do you sell?");
    const feedback = chat().getByRole("alert").filter({ hasText: "DeepSeek did not accept this key" });
    await feedback.waitFor();
    expect(await feedback.textContent()).not.toContain(KEY);
    await chat().getByRole("button", { name: "Change key" }).click();
    await chat().getByLabel("DeepSeek API key").fill(`${KEY}-2`);
    await chat().getByRole("button", { name: "Use this key" }).click();
    script = [{ text: "Nothing yet." }];
    await chat().getByRole("button", { name: "Send" }).click();
    expect(await page.getByTestId("agent-answer").textContent()).toContain("Nothing yet.");
    expect(toModel[0]?.headers.authorization).toBe(`Bearer ${KEY}-2`);
  });

  it("runs on Otari with a typed model, and sends an EU key to the EU address only", async () => {
    const key = `otk_v1_eu_${"0".repeat(32)}`;
    const address = "https://eu.api.otari.ai/api/v1/chat/completions";
    await context.route("https://eu.api.otari.ai/**", answerAsModel);
    script = [{ tool: "list_published_offers" }, { text: "XVOIS has no offers yet." }];
    await page.getByText("Otari", { exact: true }).click();
    await page.getByText("Other", { exact: true }).click();
    await page.getByLabel("Model name").fill("vendor/small-model");
    await page.locator('[data-agent-check="key"]').fill(key);
    await page.locator('[data-agent-check="key-save"]').click();
    await ask("What do you sell?");
    expect(await page.getByTestId("agent-answer").textContent()).toContain("XVOIS has no offers yet.");
    expect(toModel.map((sent) => sent.body.model)).toEqual(["vendor/small-model", "vendor/small-model"]);
    for (const request of requests) {
      const headers = await request.allHeaders();
      if ([address, "https://eu.api.otari.ai/api/v1/models"].includes(request.url())) expect(headers.authorization).toBe(`Bearer ${key}`);
      else expect(JSON.stringify([request.url(), headers, request.postData()]), request.url()).not.toContain(key);
    }
    expect(problems).toEqual([]);
  });

  it("runs on OpenAI through the Responses API", async () => {
    const key = `sk-proj-${"0".repeat(48)}`;
    const bodies: Array<Record<string, unknown>> = [];
    const outputs = [
      [{ type: "function_call", call_id: "c1", name: "list_published_offers", arguments: "{}" }],
      [{ type: "message", content: [{ type: "output_text", text: "XVOIS has no offers yet." }] }],
    ];
    await context.route("https://api.openai.com/v1/models", answerAsModel);
    await context.route("https://api.openai.com/v1/responses", async (route) => {
      expect((await route.request().allHeaders()).authorization).toBe(`Bearer ${key}`);
      bodies.push(route.request().postDataJSON());
      await route.fulfill({ json: { output: outputs.shift() }, headers: { "access-control-allow-origin": "*" } });
    });
    await page.getByText("OpenAI", { exact: true }).click();
    await page.locator('[data-agent-check="key"]').fill(key);
    await page.locator('[data-agent-check="key-save"]').click();
    await ask("What do you sell?");
    expect(await page.getByTestId("agent-answer").textContent()).toContain("XVOIS has no offers yet.");
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toMatchObject({ model: "gpt-6-luna", store: false });
    expect(problems).toEqual([]);
  });

  it("uses Gemini tools and sends its key only to Gemini", async () => {
    const key = `AIza${"0".repeat(35)}`;
    const origin = "https://generativelanguage.googleapis.com";
    const sent: unknown[] = [];
    const parts = [[{ functionCall: { name: "list_published_offers", args: {} } }], [{ text: "XVOIS has no offers yet." }]];
    await context.route(`${origin}/**`, async (route) => {
      expect((await route.request().allHeaders())["x-goog-api-key"]).toBe(key);
      if (route.request().method() === "GET") return route.fulfill({ json: { models: [] } });
      sent.push(route.request().postDataJSON());
      await route.fulfill({ json: { candidates: [{ content: { parts: parts.shift() } }] } });
    });
    await page.getByText("Gemini", { exact: true }).click();
    await page.locator('[data-agent-check="key"]').fill(key);
    await page.locator('[data-agent-check="key-save"]').click();
    await ask("What do you sell?");
    await page.getByTestId("agent-answer").waitFor();
    expect(sent).toHaveLength(2);
    expect(JSON.stringify(sent[1])).toContain("functionResponse");
    expect(await page.getByTestId("agent-answer").textContent()).toContain("XVOIS has no offers yet.");
    for (const request of requests.filter((entry) => !entry.url().startsWith(`${origin}/`))) {
      expect(JSON.stringify([request.url(), await request.allHeaders(), request.postData()])).not.toContain(key);
    }
    expect(problems).toEqual([]);
  });

  it("opens OpenRouter to the page as well", async () => {
    await context.route("https://openrouter.ai/**", answerAsModel);
    script = [{ text: "Hello." }];
    await page.getByText("OpenRouter", { exact: true }).click();
    await page.locator('[data-agent-check="key"]').fill(`sk-or-v1-${"0".repeat(64)}`);
    await page.locator('[data-agent-check="key-save"]').click();
    await ask("Hello");
    expect(await page.getByTestId("agent-answer").textContent()).toContain("Hello.");
    expect(toModel[0]?.body.model).toBe("anthropic/claude-haiku-5.5");
    expect(problems).toEqual([]);
  });

  it("tells the whole story without scripts", async () => {
    const plain = await browser.newContext({ baseURL: inject("baseUrl"), javaScriptEnabled: false });
    try {
      const still = await plain.newPage();
      await still.goto("/");
      expect(await still.getByRole("link", { name: "Find sellers with Vois" }).getAttribute("href")).toBe("/vois");
      expect(
        await still
          .locator("#how-it-works")
          .getByText(/Verify your domain/)
          .isVisible(),
      ).toBe(true);
      expect(
        await still
          .locator("#search")
          .getByText(/^Find sellers and check/)
          .isVisible(),
      ).toBe(true);
      expect(
        await still
          .locator("#agents-talk")
          .getByText(/^Vois or a connected Buyer Agent asks for an offer/)
          .isVisible(),
      ).toBe(true);
    } finally {
      await plain.close();
    }
  });

  it("uses seller placeholders in the developer guide and runs the filled-in requests", async () => {
    await page.getByRole("link", { name: "See the requests that agents send" }).click();
    await page.getByRole("heading", { level: 1, name: "Buyer Agent API reference" }).waitFor();
    const blocks = await page.locator("main pre").allTextContents();
    // The block for assistants holds only the address of the MCP server.
    const commands = blocks.filter((text) => text.startsWith("curl ")).flatMap((text) => text.split(/\n(?=curl )/));
    expect(commands).toHaveLength(6);
    expect(blocks.join("\n")).toContain("[the-website-url]/.well-known/jwks.json");
    expect(commands.join("\n")).toContain("[seller-domain]");
    expect(commands.join("\n")).not.toMatch(/acmemail\.example|harbor-mail\.com/i);
    let seller = "";
    let endpoint = "";
    let offerId = "";
    for (const command of commands) {
      const filled = command.replaceAll("[seller-domain]", seller).replaceAll("[a2a-endpoint]", endpoint);
      const path = new URL(/https?:\/\/[^\s"']+/.exec(filled)?.[0] ?? "").pathname;
      const body = /-d '(.*)'$/s.exec(filled)?.[1];
      if (!body) {
        const response = await context.request.get(path, { headers: { Accept: "application/json" } });
        expect(response.status(), command).toBe(200);
        if (path === "/agents") seller = (await response.json()).agents[0].domain;
        if (path.endsWith("/agent-card.json")) endpoint = (await response.json()).supportedInterfaces[0].url;
        continue;
      }
      const data = JSON.parse(
        body
          .replace("[offer-id]", offerId)
          .replace("[message-id]", crypto.randomUUID())
          .replace("[currency]", "IDR")
          .replace("[max-unit-price]", "100000"),
      );
      // An address of its own, so these requests do not use up what the browser visitors of the other tests may ask.
      const headers = { "A2A-Version": "1.0", "x-forwarded-for": "198.51.100.201" };
      const response = await context.request.post(path, { headers, data });
      const { result } = await response.json();
      const answer = result?.message?.parts?.at(-1)?.data;
      expect(answer, command).toBeTruthy();
      if (answer.offers) offerId = answer.offers[0].id;
      if (command.includes("request_quote")) expect(answer.quote).toBeTruthy();
    }
    expect(offerId).not.toBe("");
    for (const width of [360, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    }
  });

  it("promises no deals while they are switched off", async () => {
    expect(await page.locator("main").textContent()).not.toMatch(/\bdeals?\b/i);
  });

  it("asks for a key first", async () => {
    await page.locator('[data-agent-check="key-save"]').click();
    expect(await page.getByText("Enter your DeepSeek API key.").isVisible()).toBe(true);
    expect(await chat().count()).toBe(0);
    expect(keyChecks).toEqual([]);
  });
});

describe("chat session", () => {
  const noKey = async () => {
    await chat().waitFor({ state: "detached" });
    expect(await page.locator('[data-agent-check="key"]').inputValue()).toBe("");
  };

  it("grows out of its card to the whole screen, holds the page still, and goes back into the card", async () => {
    await card().evaluate((element) => element.scrollIntoView({ block: "center" }));
    const before = { place: await card().boundingBox(), scroll: await page.evaluate(() => scrollY) };
    await saveKey();
    await chat().waitFor();
    const cut = () => chat().evaluate((element) => getComputedStyle(element).clipPath);
    await expect.poll(cut).toBe("none");
    const size = await chat().boundingBox();
    expect(size?.height).toBe(800);
    expect(size?.x).toBe(0);
    await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe("agent-message");
    await page.mouse.wheel(0, 600);
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => scrollY)).toBe(before.scroll);
    await chat().getByRole("button", { name: "Close" }).click();
    const seen: string[] = [];
    while ((await chat().count()) > 0) seen.push(await cut().catch(() => ""));
    expect(seen.some((value) => value.startsWith("inset("))).toBe(true);
    await noKey();
    expect(await card().boundingBox()).toEqual(before.place);
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-agent-check"))).toBe("key-save");
    expect(problems).toEqual([]);
  });

  it("asks before it ends a conversation, and then forgets it with the key", async () => {
    script = [{ text: "Nothing yet." }];
    await saveKey();
    await ask("What do you sell? marker-4711");
    await page.getByTestId("agent-answer").waitFor();
    const question = page.getByRole("dialog", { name: "End this chat?" });
    await page.keyboard.press("Escape");
    await question.waitFor();
    await page.keyboard.press("Escape");
    await question.waitFor({ state: "detached" });
    await page.keyboard.press("Escape");
    await question.getByRole("button", { name: "Keep chatting" }).click();
    expect(await page.getByTestId("agent-answer").isVisible()).toBe(true);
    await chat().getByRole("button", { name: "Close" }).click();
    await question.getByRole("button", { name: "End chat" }).click();
    await noKey();
    await saveKey();
    await chat().waitFor();
    expect(await chat().textContent()).not.toContain("marker-4711");
    expect(problems).toEqual([]);
  });

  it("closes with the Back button and stays on the page", async () => {
    const address = page.url();
    await saveKey();
    await chat().waitFor();
    await page.evaluate(() => history.back());
    await noKey();
    expect(page.url()).toBe(address);
    script = [{ text: "Nothing yet." }];
    await saveKey();
    await ask("What do you sell?");
    await page.getByTestId("agent-answer").waitFor();
    await page.evaluate(() => history.back());
    const question = page.getByRole("dialog", { name: "End this chat?" });
    await question.getByRole("button", { name: "End chat" }).click();
    await noKey();
    expect(page.url()).toBe(address);
    expect(requests.filter((request) => request.isNavigationRequest())).toHaveLength(1);
    expect(problems).toEqual([]);
  });

  it("stops a question that is still running when the chat ends", async () => {
    let answered = false;
    await context.route(DEEPSEEK, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      answered = true;
      await route.fulfill({ json: { choices: [{ message: { content: "Too late." } }] } }).catch(() => undefined);
    });
    await saveKey();
    const stopped = page.waitForEvent("requestfailed", (request) => request.url() === DEEPSEEK);
    await ask("What do you sell?");
    await chat().getByRole("button", { name: "Stop" }).waitFor();
    await chat().getByRole("button", { name: "Close" }).click();
    await page.getByRole("button", { name: "End chat" }).click();
    await stopped;
    expect(answered).toBe(false);
    await noKey();
  });

  it("opens and closes at once for a visitor who asked for less motion", async () => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await saveKey();
    await chat().waitFor();
    expect(await chat().evaluate((element) => element.getAnimations().length)).toBe(0);
    await page.keyboard.press("Escape");
    await noKey();
  });

  it("fits a phone", async () => {
    await page.setViewportSize({ width: 360, height: 640 });
    await saveKey();
    await chat().waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    for (const name of ["Close", "Which sellers have published offers?", "Send"]) {
      const box = await chat().getByRole("button", { name }).boundingBox();
      expect((box?.x ?? -1) >= 0 && (box?.x ?? 0) + (box?.width ?? 999) <= 360 && (box?.y ?? 0) + (box?.height ?? 999) <= 640, name).toBe(
        true,
      );
    }
  });
});

describe("partner site", () => {
  beforeEach(linkPartner);

  const showPrices = () => page.getByRole("button", { name: /Show AcmeMail's prices/ }).click();

  it("names the destination and waits for a yes before any request, then shows the published prices", async () => {
    await showPrices();
    await dialog().waitFor();
    expect(await dialog().textContent()).toContain("https://acmemail.example");
    expect(partnerRequests()).toHaveLength(0);
    await dialog().getByRole("button", { name: "Allow once" }).click();
    const prices = page.getByTestId("partner-prices");
    await prices.waitFor();
    expect(await prices.textContent()).toContain("IDR 99,000 per month");
    expect(await prices.textContent()).not.toContain("Old plan");
    expect(await prices.textContent()).toContain("1 expired");
    expect(partnerRequests()).toHaveLength(3);
    for (const request of partnerRequests()) {
      const headers = await request.allHeaders();
      expect(headers.referer).toBeUndefined();
      expect(headers.cookie).toBeUndefined();
    }
    expect(toModel).toHaveLength(0);
    expect(problems).toEqual([]);
  });

  it("sends nothing after a no, by button or Escape", async () => {
    await showPrices();
    await dialog().getByRole("button", { name: "Not now" }).click();
    await page.getByText("You said no. Nothing was sent to acmemail.example.").waitFor();
    script = [{ tool: "acmemail_example", args: { request: "Prices?" } }, { text: "I did not contact AcmeMail." }];
    await saveKey();
    await ask("What does AcmeMail charge?");
    await dialog().waitFor();
    await page.keyboard.press("Escape");
    await page.getByTestId("agent-answer").waitFor();
    expect(await page.getByRole("dialog").count()).toBe(1);
    expect(String(toModel[1]?.body.messages.at(-1)?.content)).toMatch(/^The user declined to contact acmemail\.example/);
    expect(partnerRequests()).toHaveLength(0);
  });

  it("says so when the partner's files are missing or unreadable, shows no price, and can ask again", async () => {
    partnerFiles = null;
    await showPrices();
    await dialog().getByRole("button", { name: "Allow once" }).click();
    await page.getByText(/AcmeMail does not publish its agent files yet.*No AcmeMail prices are shown\./).waitFor();
    // A partner may answer without CORS headers. The browser then reports a failed request.
    await context.route("https://acmemail.example/**", (route) => route.abort());
    await showPrices();
    await dialog().getByRole("button", { name: "Allow once" }).click();
    await page.getByText(/AcmeMail's agent files could not be used.*No AcmeMail prices are shown\./).waitFor();
    expect(await page.getByTestId("partner-prices").count()).toBe(0);
    expect(await page.locator("main").textContent()).not.toMatch(/IDR|Rp/);
  });

  it("runs the partner's agent here, on the visitor's own provider", async () => {
    script = [
      { tool: "acmemail_example", args: { request: "Price of Start?" } },
      { tool: "list_published_offers" },
      { text: "Start is IDR 99,000 per month." },
      { text: "AcmeMail's Start plan is IDR 99,000 per month." },
    ];
    await saveKey();
    await ask("What does AcmeMail charge?");
    await dialog().getByRole("button", { name: "Allow once" }).click();
    expect(await page.getByTestId("agent-answer").textContent()).toContain("IDR 99,000 per month");
    expect(toModel[1]?.body.messages[0]?.content).toContain("You are the assistant for AcmeMail.");
    expect(String(toModel[2]?.body.messages.at(-1)?.content)).toContain("IDR 99,000 per month");
  });
});

describe("checkout return", () => {
  it("sends the code of a link nowhere when the link names no seller that shares its status", async () => {
    for (const query of ["", "?seller=unknown.example"]) {
      requests = [];
      await page.goto(`/checkout/return${query}#token=${"a".repeat(43)}`);
      await page.getByText("Checkout status is unavailable for this seller.").waitFor();
      await expect.poll(() => page.url()).not.toContain("token");
      expect(requests.filter((request) => request.method() === "POST")).toEqual([]);
    }
  });
});

describe("security headers and layout", () => {
  it("blocks requests to any site that is not listed", async () => {
    const blocked = await page.evaluate(() =>
      fetch("https://example.com/").then(
        () => "sent",
        () => "blocked",
      ),
    );
    expect(blocked).toBe("blocked");
    expect(problems.join(" ")).toMatch(/Content Security Policy/);
  });

  it("sends the headers and hides the local pages", async () => {
    const home = await context.request.get("/");
    expect(home.headers()["content-security-policy"]).toContain("connect-src 'self' https://api.deepseek.com");
    expect(home.headers()["strict-transport-security"]).toContain("max-age=");
    expect(home.headers()["x-frame-options"]).toBe("DENY");
    for (const path of ["/provider", "/actions"]) expect((await context.request.get(path)).status(), path).toBe(404);
    expect((await context.request.post("/api/xvois/compile", { data: {} })).status()).toBe(404);
    const manifest = await context.request.get("/agent-manifest.json");
    expect(manifest.headers()["access-control-allow-origin"]).toBe("*");
  });

  it("links directly to the seller directory on a phone and skips to the content", async () => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe("Skip to the content");
    const search = page.getByRole("navigation", { name: "Buyer navigation" }).getByRole("link", { name: "Seller directory" });
    expect((await search.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await search.press("Enter");
    await page.waitForURL("**/agents");
  });

  it("keeps the deal demo available and retires the payment demo", async () => {
    expect((await context.request.get("/demo/deal")).status()).toBe(200);
    expect((await context.request.get("/demo/payment")).status()).toBe(404);
  });

  it("fits phone and desktop widths, with touch targets of at least 44 pixels on a phone", async () => {
    for (const [width, height] of [
      [360, 740],
      [768, 1024],
      [1440, 900],
    ] as const) {
      await page.setViewportSize({ width, height });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${width}px`).toBeLessThanOrEqual(0);
    }
    await page.setViewportSize({ width: 360, height: 740 });
    for (const button of await page.locator("main button").all()) {
      expect((await button.boundingBox())?.height, (await button.textContent()) ?? "").toBeGreaterThanOrEqual(44);
    }
  });
});
