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
  // The page asks for this file once its scripts run.
  await Promise.all([page.waitForResponse(/\/xvois_com\.network\.json$/), page.goto("/")]);
});

afterEach(async () => {
  await context.close();
});

describe("home page", () => {
  it("shows the marked chat controls and the quote desk link, with no script or CSP errors", async () => {
    for (const mark of ["key", "key-save"]) {
      expect(await page.locator(`[data-agent-check="${mark}"]`).isVisible(), mark).toBe(true);
    }
    await saveKey();
    for (const mark of ["input", "send"]) await page.locator(`[data-agent-check="${mark}"]`).waitFor();
    await chat().getByRole("button", { name: "Close" }).click();
    await chat().waitFor({ state: "detached" });
    expect(await page.getByRole("heading", { level: 1 }).textContent()).toContain("your website");
    expect(await page.locator('a[href="/provider"], a[href="/actions"]').count()).toBe(0);
    await page.getByRole("link", { name: "Get a signed quote" }).click();
    await page.locator('a[href="/agents/acmemail.example/quote"]').click();
    await page.getByTestId("get-quote").waitFor();
    expect(problems).toEqual([]);
  });

  it("contacts no other site before the visitor does something", () => {
    expect(requests.filter((request) => !request.url().startsWith(inject("baseUrl")))).toEqual([]);
  });

  it("explains the limits of onboarding, budget search and signed quotes", async () => {
    const onboarding = page.locator("#how-it-works");
    const search = page.locator("#search");
    const quotes = page.locator("#agents-talk");
    expect(await onboarding.textContent()).toContain("add prices we could not find");
    expect(await search.getByRole("link", { name: "Search with a budget" }).getAttribute("href")).toBe("/search");
    expect(await search.textContent()).toContain("before separately charged tax and fees");
    expect(await quotes.textContent()).toContain("an estimate");
    const change = page.getByText("What happens when I change a price?", { exact: true });
    await change.click();
    expect(await page.getByText(/After XVOIS detects a price change/).isVisible()).toBe(true);
    await page.getByText("Can I stop my agent?", { exact: true }).click();
    expect(await page.getByText(/Pause or remove it from your dashboard/).isVisible()).toBe(true);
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

  it("asks the agent of a seller for a price, and asks the visitor before it goes further", async () => {
    const terms = { seller: "team-tools.example", offerId: "team_plan", quantity: 50, payment: "yearly" };
    const deal = page.getByRole("dialog", { name: "Open the example deal?" });
    script = [
      { tool: "find_sellers" },
      { tool: "price_deal", args: terms },
      { tool: "request_deal", args: terms },
      { text: "USD 10,200 for a year." },
      { tool: "request_deal", args: terms },
      { text: "Open it below." },
    ];
    await saveKey();
    await ask("What would 50 users cost at the example seller?");
    await deal.getByRole("button", { name: "Not now" }).click();
    await page.getByTestId("agent-answer").waitFor();
    expect(JSON.parse(String(toModel[2]?.body.messages.at(-1)?.content)).estimate.price.total).toEqual({
      amount: 1_020_000,
      currency: "USD",
    });
    expect(String(toModel[3]?.body.messages.at(-1)?.content)).toContain("You said no");
    expect(await page.getByRole("link", { name: /Open the example deal/ }).count()).toBe(0);
    await ask("Go on");
    expect(await deal.textContent()).toContain("team-tools.example");
    await deal.getByRole("button", { name: "Open example" }).click();
    const link = page.getByRole("link", { name: /Open the example deal/ });
    expect(await link.getAttribute("href")).toBe("/demo/deal?quantity=50&payment=yearly");
    expect(problems).toEqual([]);
  });

  it("lets the agent read the home page without the visitor's chat", async () => {
    script = [{ tool: "read_site_overview" }, { text: "It publishes prices for agents." }];
    await saveKey();
    await ask("What does XVOIS do? marker-4711");
    await page.getByTestId("agent-answer").waitFor();
    const result = String(toModel[1]?.body.messages.at(-1)?.content);
    expect(result).toContain("XVOIS reads the public pages you already have");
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

  it("shows how it works from the menu, and the website there becomes an agent", async () => {
    await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "How it works" }).click();
    const story = page.locator("#how-it-works");
    const live = () =>
      story.getByText("Live", { exact: true }).evaluate((element) => Number(getComputedStyle(element.parentElement ?? element).opacity));
    await expect.poll(live, { timeout: 15_000 }).toBe(0);
    await expect.poll(live, { timeout: 15_000 }).toBe(1);
    expect(problems).toEqual([]);
  });

  it("plays the search again and again without moving the page, and waits while a step is open", async () => {
    const scene = page.locator("#search [data-example]");
    await page.locator("#search").scrollIntoViewIfNeeded();
    await scene.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await scene.getByText("Verified").waitFor({ timeout: 20_000 });
    const height = (await scene.boundingBox())?.height;
    await scene.getByRole("button", { name: "Hotel", pressed: true }).waitFor({ timeout: 20_000 });
    expect((await scene.boundingBox())?.height).toBe(height);
    const step = scene.getByRole("button", { name: /^Read the request/ }).last();
    await step.press("Enter");
    expect(await scene.getByText("The sentence becomes a search and a limit.").last().isVisible()).toBe(true);
    const clock = () => scene.getByText(/^\d+\.\d s$/).allTextContents();
    const held = await clock();
    await page.waitForTimeout(600);
    expect(await clock()).toEqual(held);
    expect(problems).toEqual([]);
  });

  it.each([
    ["the first screen", "main [data-example]"],
    ["how it works", "#how-it-works [data-example]"],
    ["agents talk", "#agents-talk [data-example]"],
    ["trust", "#trust [data-example]"],
    ["the end", "#start [data-example]"],
  ])("moves in %s and keeps its height", async (_name, selector) => {
    const scene = page.locator(selector).first();
    await scene.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await page.locator(`${selector}[data-moves]`).first().waitFor();
    const styles = () =>
      scene.evaluate((element) => [...element.querySelectorAll("[style]")].map((part) => part.getAttribute("style")).join());
    const height = (await scene.boundingBox())?.height;
    const before = await styles();
    await page.waitForTimeout(1_200);
    expect(await styles()).not.toBe(before);
    expect((await scene.boundingBox())?.height).toBe(height);
    expect(problems).toEqual([]);
  });

  it("tells the whole story without scripts", async () => {
    const plain = await browser.newContext({ baseURL: inject("baseUrl"), javaScriptEnabled: false });
    try {
      const still = await plain.newPage();
      await still.goto("/");
      expect(await still.locator("#how-it-works").getByText("Live", { exact: true }).isVisible()).toBe(true);
      expect(await still.locator("#search").getByText("Verified").isVisible()).toBe(true);
      expect(await still.locator("#agents-talk").getByText("Verified", { exact: true }).isVisible()).toBe(true);
    } finally {
      await plain.close();
    }
  });

  it("has a guide for other agents, and every request in it works", async () => {
    await page.getByRole("link", { name: "See the requests that agents send" }).click();
    await page.getByRole("heading", { level: 1, name: "Connect an AI agent" }).waitFor();
    const { agents } = (await (await context.request.get("/agents")).json()) as { agents: Array<{ domain: string }> };
    const blocks = await page.locator("main pre").allTextContents();
    // The block for assistants holds only the address of the MCP server.
    const commands = blocks.filter((text) => text.startsWith("curl ")).flatMap((text) => text.split(/\n(?=curl )/));
    expect(commands).toHaveLength(7);
    let offerId = "";
    for (const command of commands) {
      const path = new URL(/https?:\/\/[^\s]+/.exec(command)?.[0] ?? "").pathname;
      if (path !== "/agents") expect(agents.map(({ domain }) => domain)).toContain(path.split("/")[2]);
      const body = /-d '(.*)'$/s.exec(command)?.[1];
      if (!body) {
        expect((await context.request.get(path)).status(), command).toBe(200);
        continue;
      }
      // The guide shows a budget in dollars. The seller of this test may use another currency.
      const data = JSON.parse(
        body.replace("OFFER_ID", offerId).replace('"currency":"USD","amount":2000', '"currency":"IDR","amount":100000'),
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
    for (const name of ["Close", "What would 50 users cost at the example seller?", "Send"]) {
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

  it("opens the menu on a phone with the keyboard, and skips to the content", async () => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe("Skip to the content");
    const button = page.getByRole("button", { name: "Open the menu" });
    await button.focus();
    await page.keyboard.press("Enter");
    const menu = page.locator("#site-menu");
    await menu.getByRole("link", { name: "Get a quote" }).waitFor();
    for (const link of await menu.getByRole("link").all()) expect((await link.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached" });
    expect(await button.evaluate((element) => element === document.activeElement)).toBe(true);
    expect(problems).toEqual([]);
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
