import assert from "node:assert/strict";
import { chromium, type Request } from "playwright-core";
import { keyProblem, modelProblem, PROVIDER_IDS, PROVIDERS, type ProviderId } from "../apps/web/lib/agent/providers.js";

const provider = process.argv[2] as ProviderId;
const target = new URL(process.argv[3] ?? "https://xvois.com/");
if (!PROVIDER_IDS.includes(provider)) {
  throw new Error(`Choose one model provider: ${PROVIDER_IDS.join(", ")}.`);
}
if (target.protocol !== "https:" || target.username || target.password || target.search || target.hash) {
  throw new Error("Use the HTTPS homepage of the trusted XVOIS deployment.");
}

const key = process.env.XVOIS_SMOKE_MODEL_KEY?.trim() ?? "";
const model = process.env.XVOIS_SMOKE_MODEL?.trim();
const config = PROVIDERS[provider];
const knownModels: readonly string[] = config.models;
const keyError = keyProblem(provider, key);
if (keyError) throw new Error(keyError);
if (model && (modelProblem(model) || (!config.anyModel && !knownModels.includes(model)))) {
  throw new Error("Choose a model supported by this provider.");
}
const modelOrigin = provider === "otari" && key.startsWith("otk_v1_eu_") ? "https://eu.api.otari.ai" : config.origin;

const browser = await chromium.launch({ channel: "chrome" });
let stage = "opening the homepage";
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(90_000);
  const requests: Request[] = [];
  page.on("request", (request) => requests.push(request));
  await page.goto(target.href);

  stage = "selecting the model and saving its key";
  await page.getByText(config.label, { exact: true }).click();
  if (model && knownModels.includes(model)) await page.getByText(model, { exact: true }).click();
  if (model && !knownModels.includes(model)) {
    await page.getByText("Other", { exact: true }).click();
    await page.getByLabel("Model name").fill(model);
  }
  const input = page.locator('[data-agent-check="key"]');
  await input.fill(key);
  await page.locator('[data-agent-check="key-save"]').click();
  const ask = async (question: string) => {
    await page.locator('[data-agent-check="input"]').fill(question);
    await page.locator('[data-agent-check="send"]').click();
  };

  stage = "checking a real tool call";
  await ask("Call the list_published_offers tool now and tell me which offers XVOIS publishes.");
  await page.getByText(/Read this site's published offers/).waitFor();
  await page.getByTestId("agent-answer").first().waitFor();

  stage = "reading which partners the site links";
  const partner = await page.evaluate(async () => {
    const manifest = await (await fetch("/agent-manifest.json")).json();
    const { link_labels: labels = {} } = await (await fetch(`/${manifest.hocon}`)).json();
    const [address, label] = Object.entries(labels as Record<string, string>)[0] ?? [];
    return address && label ? { origin: new URL(address).origin, label } : null;
  });
  if (partner) {
  stage = "checking consent and real partner prices";
  await ask(`Use the ${partner.label} tool to read its current prices. What does its cheapest plan cost?`);
  const consent = page.getByRole("dialog", { name: /^Contact/ });
  await consent.waitFor();
  const reachedPartner = () => requests.some((request) => new URL(request.url()).origin === partner.origin);
  assert.equal(reachedPartner(), false);
  await consent.getByRole("button", { name: "Allow once" }).click();
  const prices = page.getByTestId("partner-prices");
  await prices.waitFor();
  await page.getByTestId("agent-answer").nth(1).waitFor();
  assert.equal(reachedPartner(), true);
  assert.match(await prices.innerText(), /\d/);
  }

  stage = "checking where the key went";
  let authenticated = 0;
  for (const request of requests) {
    assert.equal(request.url().includes(key) || (request.postData()?.includes(key) ?? false), false);
    const headers = await request.allHeaders();
    if (!Object.values(headers).some((value) => value.includes(key))) continue;
    assert.equal(new URL(request.url()).origin, modelOrigin);
    const expected = provider === "gemini" ? headers["x-goog-api-key"] : headers.authorization;
    assert.equal(expected === (provider === "gemini" ? key : `Bearer ${key}`), true);
    authenticated++;
  }
  assert.ok(authenticated >= 2);
  const storage = await page.evaluate(() => JSON.stringify([document.cookie, { ...localStorage }, { ...sessionStorage }]));
  assert.equal(storage.includes(key), false);
  await page.reload();
  assert.equal(await input.inputValue(), "");
  process.stdout.write(`${config.label} ${model ?? config.models[0]} passed browser smoke on ${target.origin} via ${modelOrigin}. Partner check: ${partner ? partner.label : "skipped, the site links none"}.\n`);
} catch {
  // Do not print Playwright argument logs, request bodies, or assertion diffs for a live key.
  process.stderr.write(`${config.label} browser smoke failed while ${stage}.\n`);
  process.exitCode = 1;
} finally {
  await browser.close();
}
