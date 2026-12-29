import type { Quote } from "@xvois/trust";
import { checkQuote, type QuoteCheck } from "@/lib/quote-check";
import { call } from "@/lib/sites-client";

/** `unchecked`: nobody can tell yet if the signature fits. `missing`: the seller has not put its key on its website. */
export type SignatureCheck = QuoteCheck | { status: "unchecked"; missing: boolean };

/** Who published the key that the browser checked with. */
export type SignedPrice = { quote: Quote; check: SignatureCheck; from: "seller" | "xvois" };

type KeyAnswer = { keyId: string; from: "seller" | "xvois"; publicKey?: string; missing?: boolean };

const KEEP_MS = 60_000;
const keys = new Map<string, { at: number; answer: Promise<KeyAnswer | undefined> }>();

/** One request for each seller, also when several of its offers are checked at once. A failed one is tried again next time. */
function keyOf(domain: string): Promise<KeyAnswer | undefined> {
  const kept = keys.get(domain);
  if (kept && Date.now() - kept.at < KEEP_MS) return kept.answer;
  const answer = call<KeyAnswer>("GET", `/api/quotes/key?${new URLSearchParams({ seller: domain })}`).catch(() => {
    keys.delete(domain);
    return undefined;
  });
  keys.set(domain, { at: Date.now(), answer });
  return answer;
}

/** For tests, which use the same seller again. */
export const forgetKeys = () => keys.clear();

/** Checks in this browser that the seller signed exactly this quote. XVOIS only fetches the key from the seller's website. */
export async function checkSignature(quote: Quote, expected: { domain: string; offerId: string }): Promise<SignedPrice> {
  const answer = await keyOf(expected.domain);
  const from = answer?.from ?? "seller";
  if (!answer?.publicKey || answer.keyId !== quote.signature.keyId) {
    return { quote, from, check: { status: "unchecked", missing: answer?.missing === true } };
  }
  return { quote, from, check: await checkQuote(quote, { publicKey: answer.publicKey, now: Date.now(), expected }) };
}

/** Asks a seller for a signed price of one offer, and checks the signature. */
export async function askSignedPrice(domain: string, offerId: string, signal: AbortSignal): Promise<SignedPrice> {
  const { quote } = await call<{ quote: Quote }>("POST", "/api/quotes", { seller: domain, offerId }, signal);
  return checkSignature(quote, { domain, offerId });
}
