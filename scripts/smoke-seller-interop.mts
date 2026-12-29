import { hashQuoteRequest, quoteSchema, verifyQuote } from "@xvois/trust";
import { guardedRequest } from "@xvois/shared";
import { z } from "zod";
import { findSellerKey } from "../apps/web/lib/quote-check.js";

const [domain, offerId] = process.argv.slice(2);
if (!domain || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(domain) || !offerId || offerId.length > 200) {
  throw new Error("Provide a seller domain and an offer ID.");
}

const origin = `https://${domain}`;
const hosted = "https://xvois.com";
const id = crypto.randomUUID();
const args = { quantity: 1 };
let stage = "discovering the seller Agent Card";

async function read(url: string, body?: object) {
  const response = await guardedRequest(url, {
    timeoutMs: 8_000,
    maxBytes: 256_000,
    ...(body ? { method: "POST", body: JSON.stringify(body) } : { maxRedirects: 0 }),
    headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json", "A2A-Version": "1.0" } : {}) },
    checkResponse: ({ status, headers }) => {
      if (status !== 200 || !/^application\/(?:a2a\+)?json\b/i.test(headers.get("content-type") ?? "")) {
        throw new Error("Expected a public JSON response.");
      }
    },
  });
  return JSON.parse(response.text()) as unknown;
}

try {
  const card = z.object({
    supportedInterfaces: z.array(z.object({ url: z.string().url(), protocolBinding: z.string(), protocolVersion: z.string() })),
    skills: z.array(z.object({ id: z.string() })),
  }).parse(await read(`${origin}/.well-known/agent-card.json`));
  const supported = card.supportedInterfaces.find(({ url, protocolBinding, protocolVersion }) => {
    const endpoint = new URL(url);
    return protocolBinding === "JSONRPC" && protocolVersion === "1.0" && !endpoint.username && !endpoint.password && (
      endpoint.origin === origin || (endpoint.origin === hosted && endpoint.pathname === `/agents/${domain}/a2a`)
    );
  });
  if (!supported || !card.skills.some(({ id }) => id === "request_quote")) throw new Error("Quote action unavailable.");

  stage = "requesting the published offer";
  const request = { data: { action: "request_quote", offerId, request: args } };
  const payload = z.object({
    id: z.literal(id),
    result: z.object({ message: z.object({ parts: z.array(z.object({ data: z.unknown().optional() })) }) }),
  }).parse(await read(supported.url, { jsonrpc: "2.0", id, method: "SendMessage",
    params: { message: { messageId: id, role: "ROLE_USER", parts: [request] } },
  }));
  const { quote } = z.object({ quote: quoteSchema }).parse(payload.result.message.parts.find(({ data }) => data !== undefined)?.data);

  stage = "verifying the quote with an active key";
  const sellerKeyFile = await read(`${origin}/.well-known/xvois-keys.json`).catch(() => undefined);
  // A seller-hosted response is authoritative even if it has withdrawn the old key.
  const delegated = !sellerKeyFile && new URL(supported.url).origin === hosted
    ? await read(`${hosted}/agents/${domain}/keys.json`) : undefined;
  const file = sellerKeyFile ?? (z.object({ verification: z.literal("xvois") }).safeParse(delegated).success ? delegated : undefined);
  const key = findSellerKey(file, domain, quote.signature.keyId);
  if (!key || !quote.merchant.verified ||
    !verifyQuote(quote, { publicKey: key, expected: { domain, offerId, requestHash: hashQuoteRequest(args) } }).valid) {
    throw new Error("Quote did not verify.");
  }
  console.log(JSON.stringify({ seller: domain, offerId, basis: quote.priceBasis, total: quote.totals.total, validUntil: quote.validUntil }));
} catch {
  console.error(`Seller smoke failed while ${stage}.`);
  process.exitCode = 1;
}
