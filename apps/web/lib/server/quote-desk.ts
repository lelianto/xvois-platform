import { guardedRequest, type GuardedRequestOptions } from "@xvois/shared";
import { findQuotePublicKey, legacySellerJwks, legacySellerKeyUrl, sellerJwksUrl } from "../quote-jwks";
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
type PublishedKeySource = { key: string; mode: "seller" | "seller-legacy" } | false | undefined;

/** Looks at the seller's key file the way a visitor's browser will. */
function createKeyReader(options: KeyReaderOptions = {}) {
  const now = options.now ?? Date.now;
  const { origin } = new URL(options.publicUrl ?? publicUrlFromEnv());
  const cache = new Map<string, { at: number; answer: Promise<PublishedKeySource> }>();

  async function look(domain: string, keyId: string): Promise<PublishedKeySource> {
    try {
      const request = (url: string) =>
        guardedRequest(url, {
          ...options.request,
          // Many servers, S3 among them, name who may read the file only when the request has an origin.
          headers: { origin },
          timeoutMs: 3_000,
          maxBytes: 100_000,
        });
      const jwks = await request(sellerJwksUrl(domain));
      const legacy = jwks.status === 404;
      const response = legacy ? await request(legacySellerKeyUrl(domain)) : jwks;
      const { status } = response;
      // The browser follows no redirect. Other errors can be meant for servers only.
      if ((status >= 300 && status < 400) || status === 404 || status === 410) return false;
      if (status !== 200) return undefined;
      const readers = response.headers.get("access-control-allow-origin")?.trim();
      if (readers !== "*" && readers !== origin) return false;
      try {
        const file: unknown = JSON.parse(response.text());
        const key = findQuotePublicKey(legacy ? legacySellerJwks(file, domain) : file, keyId);
        return key ? { key, mode: legacy ? "seller-legacy" : "seller" } : false;
      } catch {
        return false;
      }
    } catch {
      return undefined;
    }
  }

  return (domain: string, keyId: string): Promise<PublishedKeySource> => {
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
export function createKeyCheck(options: KeyReaderOptions = {}) {
  const read = createKeyReader(options);
  return async (domain: string, keyId: string): Promise<boolean | undefined> => {
    const key = await read(domain, keyId);
    return key ? true : key;
  };
}

export const publishedKeySource = createKeyReader();
export const publishedKey = async (domain: string, keyId: string): Promise<PublishedKey> => {
  const source = await publishedKeySource(domain, keyId);
  return source ? source.key : source;
};
