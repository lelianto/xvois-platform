/**
 * Walks through the live site in Chrome the way a visitor does, with a live seller that you name: signed quote, key of the
 * seller, spending limit, agreement, and the same quote over A2A. Nothing is faked and nothing is ordered.
 *
 *   npx tsx scripts/check_live.ts SELLER_DOMAIN [address] [runs]
 */
import { chromium } from "playwright-core";
import { readSellerKey } from "../apps/web/lib/quote-check.js";
import { sellerJwksUrl } from "../apps/web/lib/quote-jwks.js";
import { quoteSchema, verifyQuote } from "../packages/trust/src/index.js";

async function readJson(url: string): Promise<Record<string, unknown>> {
  const response = await fetch(url, { redirect: "error" });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  if (response.headers.get("access-control-allow-origin") !== "*") throw new Error(`${url} cannot be read by other sites`);
  return (await response.json()) as Record<string, unknown>;
}

async function visit(address: string, seller: string, offerId: string): Promise<void> {
  const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(20_000);
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(error.message));
    page.on("console", (message) => {
      // The refused spending limit is an expected 422 answer.
      if (message.type() === "error" && !message.text().includes("422")) problems.push(message.text());
    });
    const status = (text: string) => page.getByTestId("quote-status").getByText(text, { exact: true }).waitFor();
    await page.goto(`${address}/agents/${seller}/quote`);
    await page.getByTestId(`offer-${offerId}`).click();
    await page.getByTestId("get-quote").click();
    await status("Verified");
    await page.getByLabel(/Spending limit/).fill("1");
    await page.getByTestId("agree").click();
    await page.getByTestId("quote-error").waitFor();
    await page.getByLabel(/Spending limit/).fill("999999999");
    await page.getByTestId("agree").click();
    await page.getByTestId("agreement").waitFor();
    if (problems.length > 0) throw new Error(`The page reported errors: ${problems.join("; ")}`);
  } finally {
    await browser.close();
  }
}

async function sendA2a(address: string, data: Record<string, unknown>): Promise<Record<string, unknown>> {
  const message = { messageId: crypto.randomUUID(), role: "ROLE_USER", parts: [{ data }] };
  const response = await fetch(`${address}/a2a`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "A2A-Version": "1.0" },
    body: JSON.stringify({ jsonrpc: "2.0", id: "1", method: "SendMessage", params: { message } }),
  });
  const answer = (await response.json()) as { result?: { message?: { parts?: Array<{ data?: Record<string, unknown> }> } } };
  const found = answer.result?.message?.parts?.find((part) => part.data)?.data;
  if (!found) throw new Error(`${String(data.action)} gave no data`);
  return found;
}

/** The first offer of the seller with a fixed price above zero. */
async function pricedOffer(address: string, seller: string): Promise<string> {
  const { offers } = (await sendA2a(address, { action: "list_offers", seller })) as {
    offers?: Array<{ id: string; price?: { priceType?: string; amount?: { amount: number } } }>;
  };
  const offer = offers?.find(({ price }) => price?.priceType === "fixed" && (price.amount?.amount ?? 0) > 0);
  if (!offer) throw new Error(`${seller} has no offer with a fixed price.`);
  return offer.id;
}

async function askOverA2a(address: string, seller: string, offerId: string): Promise<string> {
  const quote = quoteSchema.parse((await sendA2a(address, { action: "request_quote", seller, offerId })).quote);
  const { keyId } = quote.signature;
  // A seller publishes the key on its own domain, or lets XVOIS publish it.
  const jwks = await fetch(sellerJwksUrl(seller), { redirect: "manual" });
  await jwks.body?.cancel();
  const mode = jwks.status === 404 ? "seller-legacy" : "seller";
  const publicKey = await readSellerKey(seller, keyId, { mode }).catch(() =>
    readSellerKey(seller, keyId, { mode: "xvois", fetchImpl: (path, init) => fetch(new URL(String(path), address), init) }),
  );
  const check = verifyQuote(quote, { publicKey, expected: { domain: seller, offerId } });
  if (!check.valid) throw new Error(`The A2A quote is not valid: ${check.reasons.join(" ")}`);
  return `${quote.totals.total.currency} ${quote.totals.total.amount}, ${quote.priceBasis}, seller approved: ${quote.merchant.verified}`;
}

async function main(): Promise<void> {
  const seller = process.argv[2] ?? "";
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(seller)) throw new Error("Name the domain of a live seller first.");
  const address = new URL(process.argv[3] ?? "https://xvois.com").origin;
  const runs = Number(process.argv[4] ?? 1);
  for (const file of [
    "agent-manifest.json",
    "links.json",
    "openapi.json",
    "mcp/server-card",
    "mcp/sellers/server-card",
    ".well-known/agent-card.json",
    ".well-known/agent-skills/index.json",
    ".well-known/ai-catalog.json",
    ".well-known/api-catalog",
    ".well-known/mcp/server-card.json",
    ".well-known/jwks.json",
  ]) {
    await readJson(`${address}/${file}`);
  }
  const offerId = await pricedOffer(address, seller);
  for (let run = 1; run <= runs; run += 1) {
    await visit(address, seller, offerId);
    console.log(`Run ${run}: quote desk OK. A2A quote OK (${await askOverA2a(address, seller, offerId)}).`);
  }
}

await main();
