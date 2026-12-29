import { randomBytes } from "node:crypto";
import type { Offer, PriceRate } from "@xvois/compiler";
import { XvoisError } from "@xvois/shared";
import type { Store } from "@xvois/store";
import type { SitePage } from "@xvois/trust";
import type { FoundLink } from "./contract.js";

/** What was read from one website. `observedAt` of a page or price says when that part was last seen. */
export interface SiteContent {
  /** This content was created as a blank draft without reading the website. */
  manual?: true;
  /** Origin of the website, for example `https://www.shop.example/`. */
  siteUrl: string;
  name: string;
  /** The title holds letters that imitate others, so the name is the domain and a person has to look. */
  lookalike: boolean;
  readAt: string;
  pages: SitePage[];
  offers: Offer[];
  skipped: Array<{ url: string; reason: string }>;
  /** Where the website itself sends its buyers. Proposals for the owner, never shown to buyers from here. */
  foundLinks?: FoundLink[];
  /** Prices for each piece or year. Only read for buyers who look at a website that has not joined, and never kept for an owner. */
  rates?: PriceRate[];
  /** Transient result of reading the extra public pricing page requested for Preview. */
  pricingPage?: { sourceUrl: string; annual?: Array<{ plan: string; evidence: string }> };
}

export const CONTENTS = "site_contents";
const PARTS = "site_content_parts";
/** One UTF-16 unit needs at most 3 bytes in a stored string, so a part stays below the limit of a document. */
const PART_LENGTH = 250_000;
const MAX_PARTS = 20;
const MAX_CACHED = 100;

export type ContentHead = { parts: number; owner: string; at: number };

export interface ContentStore {
  /** Writes a new version under a new id. Nobody sees it until a site or a preview points to that id. */
  write(content: SiteContent, owner: string): Promise<string>;
  /** Undefined when the version was removed. Treat the result as read-only: it is shared. */
  read(id: string): Promise<SiteContent | undefined>;
  remove(id: string): Promise<void>;
}

export function createContentStore(store: Store, now: () => number): ContentStore {
  // A version never changes, so it can stay in memory without a time limit.
  const cache = new Map<string, SiteContent>();
  const remember = (id: string, content: SiteContent) => {
    cache.delete(id);
    cache.set(id, content);
    const oldest = cache.keys().next().value;
    if (cache.size > MAX_CACHED && oldest !== undefined) cache.delete(oldest);
  };
  const partId = (id: string, index: number) => `${id}-${String(index).padStart(3, "0")}`;

  return {
    async write(content, owner) {
      const json = JSON.stringify(content);
      const parts = Math.ceil(json.length / PART_LENGTH);
      if (parts > MAX_PARTS) throw new XvoisError("RESPONSE_TOO_LARGE", "This website has too much content to keep.");
      const id = randomBytes(24).toString("hex");
      // The head comes first, so the daily job finds the parts of a write that never finished.
      const head: ContentHead = { parts, owner, at: now() };
      await store.transaction(async (tx) => tx.set(CONTENTS, id, head));
      for (let index = 0; index < parts; index += 1) {
        const text = json.slice(index * PART_LENGTH, (index + 1) * PART_LENGTH);
        await store.transaction(async (tx) => tx.set(PARTS, partId(id, index), { text }));
      }
      return id;
    },
    async read(id) {
      const known = cache.get(id);
      if (known) {
        remember(id, known);
        return known;
      }
      const head = await store.get<ContentHead>(CONTENTS, id);
      if (!head) return undefined;
      const parts = await Promise.all(
        Array.from({ length: head.parts }, (_item, index) => store.get<{ text: string }>(PARTS, partId(id, index))),
      );
      if (parts.some((part) => part === undefined)) return undefined;
      const content = JSON.parse(parts.map((part) => part?.text).join("")) as SiteContent;
      remember(id, content);
      return content;
    },
    async remove(id) {
      cache.delete(id);
      await store.transaction(async (tx) => {
        const head = await tx.get<ContentHead>(CONTENTS, id);
        for (let index = 0; index < (head?.parts ?? 0); index += 1) tx.delete(PARTS, partId(id, index));
        tx.delete(CONTENTS, id);
      });
    },
  };
}
