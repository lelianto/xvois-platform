import type { Quote } from "@xvois/trust";
import { canonicalStringify } from "@xvois/trust/canonical";
import { isRecord } from "./agent/network";
import { minorUnitDigits } from "./agent/offers";

/** The visitor checks the signature against the key source the seller uses. */
export type QuoteCheck = { status: "verified" } | { status: "expired" | "invalid" | "unsupported"; reason: string };
export type Money = Quote["totals"]["total"];

export class SellerKeyError extends Error {
  constructor(
    readonly code: "SELLER_KEY_UNAVAILABLE" | "SELLER_KEY_REFUSED",
    message: string,
  ) {
    super(message);
    this.name = "SellerKeyError";
  }
}

const encoder = new TextEncoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(text: unknown): Uint8Array<ArrayBuffer> | undefined {
  if (typeof text !== "string" || !/^[A-Za-z0-9_-]+$/.test(text)) return undefined;
  try {
    return Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (character) => character.charCodeAt(0));
  } catch {
    return undefined;
  }
}

/** The public key with this id, when the key file is about this domain and the key may sign quotes. */
export function findSellerKey(file: unknown, domain: string, keyId: string): string | undefined {
  const keys = isRecord(file) && file.domain === domain && Array.isArray(file.keys) ? file.keys : [];
  const key = keys.find((item): item is Record<string, unknown> => isRecord(item) && item.keyId === keyId);
  const usable = key?.status === "active" && key.alg === "ed25519" && Array.isArray(key.use) && key.use.includes("quote");
  return usable && typeof key.publicKey === "string" ? key.publicKey : undefined;
}

export type QuoteKeyMode = "seller" | "xvois";

/** The page sets the key source from the seller’s policy. Each mode has a single trusted origin. */
export async function readSellerKey(
  domain: string,
  keyId: string,
  options: { fetchImpl?: typeof fetch; mode?: QuoteKeyMode } = {},
): Promise<string> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const hosted = options.mode === "xvois";
  const url = hosted ? `/agents/${encodeURIComponent(domain)}/keys.json` : `https://${domain}/.well-known/xvois-keys.json`;
  let file: unknown;
  try {
    const response = await fetchImpl(url, {
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(String(response.status));
    file = await response.json();
  } catch {
    throw new SellerKeyError("SELLER_KEY_UNAVAILABLE", `The public key could not be read from ${hosted ? "XVOIS" : domain}.`);
  }
  const publicKey = !hosted || (isRecord(file) && file.verification === "xvois") ? findSellerKey(file, domain, keyId) : undefined;
  if (publicKey === undefined) {
    throw new SellerKeyError(
      "SELLER_KEY_REFUSED",
      hosted ? `XVOIS has no active delegated key for ${domain}.` : `${domain} does not list the key that signed this quote.`,
    );
  }
  return publicKey;
}

/** Returns undefined when this browser cannot check Ed25519 signatures. */
async function verifySignature(
  subtle: SubtleCrypto | null | undefined,
  publicKey: string,
  signature: unknown,
  body: Uint8Array<ArrayBuffer>,
): Promise<boolean | undefined> {
  if (!subtle) return undefined;
  const rawKey = fromBase64Url(publicKey);
  const rawSignature = fromBase64Url(signature);
  if (rawKey?.length !== 32 || rawSignature?.length !== 64) return false;
  try {
    const key = await subtle.importKey("raw", rawKey, { name: "Ed25519" }, false, ["verify"]);
    return await subtle.verify({ name: "Ed25519" }, key, rawSignature, body);
  } catch (error) {
    // Only a missing algorithm means "cannot check". Anything else counts as a failed check.
    return error instanceof DOMException && error.name === "NotSupportedError" ? undefined : false;
  }
}

export interface QuoteCheckOptions {
  /** From `readSellerKey`, never from the quote. */
  publicKey: string;
  now: number;
  expected: { domain: string; offerId: string };
  subtle?: SubtleCrypto | null;
}

export async function checkQuote(quote: Quote, options: QuoteCheckOptions): Promise<QuoteCheck> {
  const invalid = (reason: string): QuoteCheck => ({ status: "invalid", reason });
  if (!isRecord(quote) || !isRecord(quote.signature)) return invalid("This is not a quote.");
  const { signature, ...unsigned } = quote;
  if (signature.alg !== "ed25519") return invalid("The quote uses another kind of signature.");
  const subtle = options.subtle === undefined ? globalThis.crypto?.subtle : options.subtle;
  const signed = await verifySignature(subtle, options.publicKey, signature.value, encoder.encode(canonicalStringify(unsigned)));
  if (signed === undefined) return { status: "unsupported", reason: "This browser cannot check Ed25519 signatures." };
  if (!signed) return invalid("The signature does not match. The quote was changed after the seller signed it.");
  // The content can be trusted from here on, so it can also be compared.
  if (quote.merchant.domain !== options.expected.domain) return invalid("The quote is from another seller.");
  if (quote.offer.id !== options.expected.offerId) return invalid("The quote is for another offer.");
  if (!(options.now < Date.parse(quote.validUntil))) return { status: "expired", reason: "The quote has expired." };
  return { status: "verified" };
}

async function quoteHash(quote: Quote): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(canonicalStringify(quote)));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Signs the quote with a key made for this one agreement. The private key cannot be read, and is then dropped. */
export async function acceptQuote(quote: Quote, spendingLimit: Money | null): Promise<{ buyerKey: string; acceptance: string }> {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"])) as CryptoKeyPair;
  const buyerKey = toBase64Url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
  const payload = { typ: "xvois-quote-acceptance", quoteHash: await quoteHash(quote), buyerKey, spendingLimit };
  const body = encoder.encode(canonicalStringify(payload));
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, pair.privateKey, body));
  return { buyerKey, acceptance: `${toBase64Url(body)}.${toBase64Url(signature)}` };
}

/** True when the seller signed a receipt for exactly this quote and this buyer key. */
export async function checkReceipt(receipt: unknown, options: { quote: Quote; buyerKey: string; publicKey: string }): Promise<boolean> {
  const parts = typeof receipt === "string" ? receipt.split(".") : [];
  const body = fromBase64Url(parts[0]);
  if (parts.length !== 2 || !body) return false;
  if ((await verifySignature(crypto.subtle, options.publicKey, parts[1], body)) !== true) return false;
  const payload = JSON.parse(new TextDecoder().decode(body)) as unknown;
  return (
    isRecord(payload) &&
    payload.typ === "xvois-quote-receipt" &&
    payload.buyerKey === options.buyerKey &&
    payload.quoteHash === (await quoteHash(options.quote))
  );
}

export function formatMoney({ amount, currency }: Money): string {
  const digits = minorUnitDigits(currency);
  const options = { minimumFractionDigits: digits, maximumFractionDigits: digits };
  const value = amount / 10 ** digits;
  return currency === "IDR" ? `Rp${value.toLocaleString("id-ID", options)}` : `${currency} ${value.toLocaleString("en-US", options)}`;
}

export function formatCountdown(remainingMs: number): string {
  const seconds = Math.max(0, Math.floor(remainingMs / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}
