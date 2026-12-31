import { createHash, createPrivateKey, createPublicKey, hkdfSync } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { hasContent, shortName, testAidFromEnv, type ApprovedSite, type LiveSite, type LiveSites } from "@xvois/onboarding";
import { approvedContent, loadBundleDirectory, type LoadedBundle } from "@xvois/runtime";
import { XvoisError } from "@xvois/shared";
import { platformIfReady } from "./platform";
import { logError } from "./log";

export interface SellerKey {
  /** Ed25519 private key, as PEM. */
  privateKey: string;
  keyId: string;
}

export interface Seller {
  /** Only a site that an account published. Its owner sees what the agent did. */
  siteId?: string;
  domain: string;
  name: string;
  siteUrl: string;
  bundle: LoadedBundle;
  key?: SellerKey;
  hostedQuoteKey?: true;
  /** True while the proof of the domain is gone. The agent still answers, but nothing new is promised in its name. */
  quotesPaused?: boolean;
  /** What the owner approved and is still valid at this moment. */
  approved(): ApprovedSite;
}

export interface SellerDirectory {
  /** Undefined for a domain XVOIS does not serve. Throws `CONFIG_ERROR` when its files cannot be read. */
  find(domain: string, options?: { fresh?: boolean }): Promise<Seller | undefined>;
  /** Sellers with at least one valid approval, by domain. A broken folder is reported and left out. */
  live(): Promise<Seller[]>;
}

export interface SellerDirectoryOptions {
  /** Holds one folder per seller, named after its domain. A new folder needs no new code and no restart. */
  root?: string;
  /** Sellers whose files are somewhere else. They win over a folder with the same name. */
  fixed?: Array<{ domain: string; dir: string }>;
  keyFor?: (domain: string) => SellerKey | undefined;
  now?: () => number;
  /** How long files are kept in memory before they are read again. */
  refreshMs?: number;
  onError?: (error: unknown) => void;
}

const DOMAIN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

const normalize = (domain: string) => domain.trim().toLowerCase();

export function createSellerDirectory(options: SellerDirectoryOptions): SellerDirectory {
  const now = options.now ?? Date.now;
  const refreshMs = options.refreshMs ?? 30_000;
  const onError = options.onError ?? ((error: unknown) => logError("seller data could not be read", error));
  const cache = new Map<string, { at: number; seller: Promise<Seller> }>();
  let listing: { at: number; dirs: Promise<Map<string, string>> } | undefined;

  const fresh = (at: number) => now() - at >= 0 && now() - at < refreshMs;

  async function readListing(): Promise<Map<string, string>> {
    const dirs = new Map<string, string>();
    if (options.root) {
      for (const entry of await readdir(options.root, { withFileTypes: true })) {
        if (entry.isDirectory() && DOMAIN.test(entry.name)) dirs.set(entry.name, join(options.root, entry.name));
      }
    }
    for (const { domain, dir } of options.fixed ?? []) dirs.set(normalize(domain), dir);
    return dirs;
  }

  function directories(): Promise<Map<string, string>> {
    if (listing && fresh(listing.at)) return listing.dirs;
    const dirs = readListing().catch((error: unknown) => {
      listing = undefined;
      throw new XvoisError("CONFIG_ERROR", "The sellers could not be read.", { cause: String(error) });
    });
    listing = { at: now(), dirs };
    return dirs;
  }

  async function read(domain: string, dir: string): Promise<Seller> {
    const bundle = await loadBundleDirectory(dir);
    const site = bundle.manifest.xvois?.site;
    // The folder name decides which domain an agent speaks for, so the files must agree with it.
    if (!site?.url || new URL(site.url).hostname.toLowerCase() !== domain) throw new Error(`The files in ${dir} are not from ${domain}.`);
    const siteUrl = site.url;
    const key = options.keyFor?.(domain);
    return {
      domain,
      name: shortName(site.title, domain),
      siteUrl,
      bundle,
      ...(key ? { key } : {}),
      approved: () => approvedContent(bundle, { siteUrl, now: new Date(now()).toISOString() }),
    };
  }

  function load(domain: string, dir: string): Promise<Seller> {
    const kept = cache.get(domain);
    if (kept && fresh(kept.at)) return kept.seller;
    const seller = read(domain, dir).catch((error: unknown) => {
      cache.delete(domain);
      // A missing file is our problem, so the caller must not see it as a mistake in the request.
      throw new XvoisError("CONFIG_ERROR", "The seller data could not be read.", { cause: String(error) });
    });
    cache.set(domain, { at: now(), seller });
    return seller;
  }

  return {
    async find(input) {
      const domain = normalize(input);
      const dir = (await directories()).get(domain);
      return dir === undefined ? undefined : load(domain, dir);
    },
    async live() {
      const entries = [...(await directories())].sort(([a], [b]) => (a < b ? -1 : 1));
      const sellers = await Promise.all(
        entries.map(([domain, dir]) =>
          load(domain, dir).catch((error: unknown) => {
            onError(error);
            return undefined;
          }),
        ),
      );
      return sellers.filter((seller) => seller !== undefined).filter(isLive);
    },
  };
}

/** A seller without a valid approval is not an agent, even when its files are here. */
export function isLive(seller: Seller): boolean {
  return hasContent(seller.approved());
}

const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

/** Raw Ed25519 public key as base64url, the value of the public JWK's x field. */
export function publicKeyOf(privateKey: string): string {
  return createPublicKey(privateKey).export({ format: "der", type: "spki" }).subarray(-32).toString("base64url");
}

/** One secret gives every seller its own key, so a new seller needs no new secret. */
export function deriveSellerKey(masterKey: string, domain: string): SellerKey {
  const secret = Buffer.from(masterKey, "base64");
  if (secret.length < 32) throw new XvoisError("CONFIG_ERROR", "XVOIS_SELLER_MASTER_KEY must be 32 random bytes or more, as base64.");
  const seed = Buffer.from(hkdfSync("sha256", secret, normalize(domain), "xvois-seller-quote/v1", 32));
  const key = createPrivateKey({ key: Buffer.concat([ED25519_PKCS8_PREFIX, seed]), format: "der", type: "pkcs8" });
  const privateKey = key.export({ format: "pem", type: "pkcs8" }).toString();
  return { privateKey, keyId: `xvois-${createHash("sha256").update(publicKeyOf(privateKey)).digest("hex").slice(0, 12)}` };
}

/** The key of a published site. When a domain moves to another account, the new owner gets a new key. */
export function keyNameOf({ host, epoch, approvals }: Pick<LiveSite, "host" | "epoch"> & Partial<Pick<LiveSite, "approvals">>): string {
  const name = epoch === 1 ? host : `${host}#${epoch}`;
  return approvals?.hostedQuoteGrant ? `${name}#hosted:${approvals.hostedQuoteGrant}` : name;
}

function publishedSeller(site: LiveSite, keyFor?: (name: string) => SellerKey | undefined): Seller {
  const { host, name, siteUrl, approvals } = site;
  const { offers, pages } = site.approved();
  const key = keyFor?.(keyNameOf(site));
  return {
    siteId: site.id,
    // Quotes and key files name the exact host, so this does too.
    domain: host,
    name,
    siteUrl,
    bundle: {
      manifest: { name: host, front_man: "", hocon: "", xvois: { site: { url: siteUrl, title: name } } },
      capabilities: [],
      heldBack: [],
      offers,
      offerApprovals: approvals.offers,
      pages,
      pageApprovals: approvals.pages,
      issues: [],
    },
    ...(key ? { key } : {}),
    ...(site.mayQuote ? {} : { quotesPaused: true }),
    ...(site.mayQuote && approvals.hostedQuoteGrant ? { hostedQuoteKey: true as const } : {}),
    approved: site.approved,
  };
}

/** The sellers from files, then the sites that owners published in the shared store. A file wins over the store. */
export function withPublishedSites(
  files: SellerDirectory,
  options: {
    /** Asked on every use, so the first request opens the store. Undefined when there is none. */
    sites: () => Pick<LiveSites, "find" | "list"> | undefined;
    keyFor?: (name: string) => SellerKey | undefined;
    onError?: (error: unknown) => void;
  },
): SellerDirectory {
  const onError = options.onError ?? ((error: unknown) => logError("published sites could not be read", error));
  return {
    async find(domain, lookup) {
      const seller = await files.find(domain);
      if (seller) return seller;
      const site = await options
        .sites()
        ?.find(domain, lookup)
        .catch((error: unknown) => {
          throw new XvoisError("CONFIG_ERROR", "The seller data could not be read.", { cause: String(error) });
        });
      return site && publishedSeller(site, options.keyFor);
    },
    async live() {
      const [first, published] = await Promise.all([
        files.live(),
        // Without the store the sellers from files still work.
        Promise.resolve(options.sites()?.list()).catch((error: unknown) => {
          onError(error);
          return undefined;
        }),
      ]);
      const names = new Set(first.map(({ domain }) => domain));
      const more = (published ?? []).filter(({ host }) => !names.has(host)).map((site) => publishedSeller(site, options.keyFor));
      return [...first, ...more].sort((a, b) => (a.domain < b.domain ? -1 : 1));
    },
  };
}

let shared: SellerDirectory | undefined;

export function getSellers(): SellerDirectory {
  if (shared) return shared;
  const derived = (name: string) => (XVOIS_SELLER_MASTER_KEY ? deriveSellerKey(XVOIS_SELLER_MASTER_KEY, name) : undefined);
  const { XVOIS_SELLERS_DIR, XVOIS_SELLER_MASTER_KEY, XVOIS_QUOTE_KEY_DOMAIN, XVOIS_QUOTE_SIGNING_KEY, XVOIS_QUOTE_KEY_ID } = process.env;
  const ownKeyDomain = XVOIS_QUOTE_KEY_DOMAIN?.trim() ? normalize(XVOIS_QUOTE_KEY_DOMAIN) : undefined;
  // Never swallowed below: a server with an aid for tests must not answer at all.
  testAidFromEnv(process.env);
  const keyFor = (name: string): SellerKey | undefined => {
    // A seller that already publishes a key of its own keeps it. The name of a later owner has a number in it, see
    // `keyNameOf`, so this key never goes to another account.
    if (name === ownKeyDomain) {
      return XVOIS_QUOTE_SIGNING_KEY ? { privateKey: XVOIS_QUOTE_SIGNING_KEY, keyId: XVOIS_QUOTE_KEY_ID ?? "xvois-2026-12" } : undefined;
    }
    return derived(name);
  };
  const files = createSellerDirectory({
    root: XVOIS_SELLERS_DIR ?? resolve(process.cwd(), "../../deploy/sellers"),
    keyFor,
  });
  shared = withPublishedSites(files, { sites: () => platformIfReady()?.siteTools.live, keyFor });
  return shared;
}
