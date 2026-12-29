import { XvoisError } from "@xvois/shared";
import type { Store } from "@xvois/store";
import type { Ownership, SiteClaims } from "@xvois/trust";
import type { ContentStore, SiteContent } from "./content-store.js";
import { readDomain } from "./names.js";
import { hasContent, type ApprovedSite } from "./site-answer.js";
import { answerableContent, HOLDS, mayAnswer, siteKey, SITES, type Approvals, type Hold, type SiteRecord } from "./site-record.js";

/** One published site, as visitors and other agents see it. */
export interface LiveSite {
  /** Names the site together with its account. Not for visitors. */
  id: string;
  /** The exact host. Quotes and key files name it. */
  host: string;
  /** What the owner proved: the host without `www.`. */
  domain: string;
  name: string;
  siteUrl: string;
  /** Goes up when the domain moves to another account, which then needs a new key. */
  epoch: number;
  /** False while the proof is gone: then nothing with a price may be promised. */
  mayQuote: boolean;
  approvals: Approvals;
  /** What the agent may say at this moment. */
  approved(): ApprovedSite;
}

export interface LiveSites {
  /** Takes the domain or the exact host. Undefined when no agent runs there now. */
  find(domain: string, options?: { fresh?: boolean }): Promise<LiveSite | undefined>;
  list(): Promise<LiveSite[]>;
}

export interface LiveSitesOptions {
  store: Store;
  claims: Pick<SiteClaims, "owner">;
  contents: ContentStore;
  allowLoopback?: boolean;
  now?: () => number;
  /** How long a live site from the store is used again. A pause is visible everywhere after this time. */
  refreshMs?: number;
  onError?: (error: unknown) => void;
}

const MAX_REMEMBERED = 1_000;
const AT_ONCE = 10;

interface Found {
  record: SiteRecord;
  ownership: Ownership;
  hold: Hold | undefined;
  content: SiteContent;
}

export function createLiveSites(options: LiveSitesOptions): LiveSites {
  const { store, claims, contents, refreshMs = 3_000 } = options;
  const onError = options.onError ?? ((error: unknown) => console.error("a published site could not be read", error));
  const now = options.now ?? Date.now;
  const cache = new Map<string, { at: number; found: Promise<Found | undefined> }>();
  let listing: { at: number; domains: Promise<string[]> } | undefined;
  const fresh = (at: number) => now() - at >= 0 && now() - at < refreshMs;

  async function load(domain: string): Promise<Found | undefined> {
    // A new version can replace the one that was just looked up, so a missing one is looked up again.
    for (let tries = 0; tries < 3; tries += 1) {
      const ownership = await claims.owner(domain);
      if (!ownership) return undefined;
      const [record, hold] = await Promise.all([
        store.get<SiteRecord>(SITES, siteKey(ownership.accountId, domain)),
        store.get<Hold>(HOLDS, domain),
      ]);
      if (!record || !mayAnswer({ record, ownership, hold })) return undefined;
      const content = await contents.read(record.contentId);
      if (content) return { record, ownership, hold, content };
    }
    throw new XvoisError("STORE_CONFLICT", `The content of ${domain} could not be read.`);
  }

  function look(domain: string, freshLookup = false): Promise<Found | undefined> {
    const kept = cache.get(domain);
    if (!freshLookup && kept && fresh(kept.at)) return kept.found;
    const entry = { at: now(), found: load(domain) };
    const forget = () => {
      if (cache.get(domain) === entry) cache.delete(domain);
    };
    // "Not live" is not kept, so an owner who has just put the agent live never sees an old answer.
    entry.found.then((found) => found ?? forget(), forget);
    cache.delete(domain);
    cache.set(domain, entry);
    const oldest = cache.keys().next().value;
    if (cache.size > MAX_REMEMBERED && oldest !== undefined) cache.delete(oldest);
    return entry.found;
  }

  function describe({ record, ownership, content }: Found): LiveSite | undefined {
    const { host, domain, name, siteUrl, approvals } = record;
    if (!approvals) return undefined;
    const mayQuote = ownership.status === "verified";
    const approved = (): ApprovedSite => {
      const { buyLinks, ...rest } = answerableContent(record, content, now());
      // Nobody is sent to pay in the name of a domain that may have another owner by now.
      return { ...rest, ...(buyLinks && mayQuote ? { buyLinks } : {}) };
    };
    if (!hasContent(approved())) return undefined;
    return { id: siteKey(record.accountId, domain), host, domain, name, siteUrl, epoch: ownership.epoch, mayQuote, approvals, approved };
  }

  async function publishedDomains(): Promise<string[]> {
    const domains = new Set<string>();
    for (let after: string | undefined; ; ) {
      const page = await store.list<SiteRecord>(SITES, {
        where: { field: "wanted", value: "live" },
        limit: 200,
        ...(after ? { after } : {}),
      });
      for (const { data } of page) domains.add(data.domain);
      after = page.at(-1)?.id;
      if (page.length < 200) return [...domains].sort();
    }
  }

  return {
    async find(input, lookup) {
      const domain = readDomain(input, { allowLoopback: options.allowLoopback === true })?.domain;
      const found = domain && (await look(domain, lookup?.fresh));
      return found ? describe(found) : undefined;
    },
    async list() {
      if (!listing || !fresh(listing.at)) {
        const next = { at: now(), domains: publishedDomains() };
        next.domains.catch(() => {
          if (listing === next) listing = undefined;
        });
        listing = next;
      }
      const domains = await listing.domains;
      const sites: LiveSite[] = [];
      for (let index = 0; index < domains.length; index += AT_ONCE) {
        const found = await Promise.all(
          domains.slice(index, index + AT_ONCE).map((domain) =>
            // One broken site must not hide the others.
            look(domain).catch((error: unknown) => {
              onError(error);
              return undefined;
            }),
          ),
        );
        for (const item of found) {
          const site = item && describe(item);
          if (site) sites.push(site);
        }
      }
      return sites;
    },
  };
}
