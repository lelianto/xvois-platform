import { guardedRequest, type GuardedRequestOptions } from "@xvois/shared";
import { findSellerKey } from "../quote-check";
import { publicUrlFromEnv } from "./platform";
import { isLive, type Seller, type SellerDirectory } from "./sellers";

export interface QuoteSeller {
  domain: string;
  name: string;
}

export const canQuote = (seller: Seller): boolean => seller.key !== undefined && !seller.quotesPaused;

/** Live sellers with an approved price. */
export async function quoteSellers(sellers: SellerDirectory): Promise<QuoteSeller[]> {
  return (await sellers.live())
    .filter((seller) => isLive(seller) && seller.approved().offers.some((offer) => offer.price.priceType === "fixed"))
    .map(({ domain, name }) => ({ domain, name }));
}

const REMEMBER_MS = 60_000;
const MAX_REMEMBERED = 500;

interface KeyReaderOptions {
  request?: Pick<GuardedRequestOptions, "fetchImpl" | "resolver">;
  now?: () => number;
  publicUrl?: string;
}

/** The public key on the seller's own website. False when a browser could not use it, undefined when this server cannot tell. */
export type PublishedKey = string | false | undefined;

/** Looks at the seller's key file the way a visitor's browser will. */
function createKeyReader(options: KeyReaderOptions = {}) {
  const now = options.now ?? Date.now;
  const { origin } = new URL(options.publicUrl ?? publicUrlFromEnv());
  const cache = new Map<string, { at: number; answer: Promise<PublishedKey> }>();

  async function look(domain: string, keyId: string): Promise<PublishedKey> {
    try {
      const response = await guardedRequest(`https://${domain}/.well-known/xvois-keys.json`, {
        ...options.request,
        // Many servers, S3 among them, name who may read the file only when the request has an origin.
        headers: { origin },
        timeoutMs: 3_000,
        maxBytes: 100_000,
      });
      const { status } = response;
      // The browser follows no redirect. Other errors can be meant for servers only.
      if ((status >= 300 && status < 400) || status === 404 || status === 410) return false;
      if (status !== 200) return undefined;
      const readers = response.headers.get("access-control-allow-origin")?.trim();
      if (readers !== "*" && readers !== origin) return false;
      try {
        return findSellerKey(JSON.parse(response.text()), domain, keyId) ?? false;
      } catch {
        return false;
      }
    } catch {
      return undefined;
    }
  }

  return (domain: string, keyId: string): Promise<PublishedKey> => {
    const name = `${domain} ${keyId}`;
    const kept = cache.get(name);
    if (kept && now() - kept.at < REMEMBER_MS) return kept.answer;
    const answer = look(domain, keyId);
    cache.delete(name);
    cache.set(name, { at: now(), answer });
    const oldest = cache.keys().next().value;
    if (cache.size > MAX_REMEMBERED && oldest !== undefined) cache.delete(oldest);
    return answer;
  };
}

/** Only warns early on the quote page: there the browser reads the key from the seller by itself. */
export function createKeyCheck(options: KeyReaderOptions = {}, read = createKeyReader(options)) {
  return async (domain: string, keyId: string): Promise<boolean | undefined> => {
    const key = await read(domain, keyId);
    return typeof key === "string" ? true : key;
  };
}

export const publishedKey = createKeyReader();
export const keyIsPublished = createKeyCheck({}, publishedKey);
