import { createHash } from "node:crypto";
import { XvoisError } from "@xvois/shared";
import type { Store } from "@xvois/store";
import { parseVerifiableSite } from "@xvois/trust";
import type { ContentStore, SiteContent } from "./content-store.js";
import type { Answer, Preview, PreviewPriceEvidence } from "./contract.js";
import { clientKey, countUse, DAY_MS, PLACE_MS, randomId, timedId, type Places, type Rule } from "./limits.js";
import { answerQuestion } from "./site-answer.js";
import { offerItem, pageItem } from "./site-record.js";
import type { WebsiteReader } from "./website-reader.js";

export const PREVIEWS = "site_previews";
const SHARED = "site_preview_addresses";
const HOUR_MS = 3_600_000;
export const PREVIEW_MS = DAY_MS;
/** People who ask for the same address within this time get the same preview, and the website is read once. */
export const SHARED_MS = 15 * 60_000;

export type PreviewRecord = {
  domain: string;
  host: string;
  contentId: string;
  addressKey: string;
  expiresAt: number;
  pricingEvidence?: PreviewPriceEvidence[];
};
type SharedAddress = { previewId?: string; readAt?: number; reading?: { token: string; until: number } };

const PREVIEW_ID = /^\d{13}-[0-9a-f]{48}$/;
const gone = () => new XvoisError("NOT_FOUND", "This preview is not available any more. Enter the address again.");

export interface Previews {
  make(input: { url: string; client: string; manual?: true }): Promise<Preview>;
  get(id: string): Promise<Preview>;
  ask(id: string, question: string): Promise<Answer>;
  /** The full content, for a site that starts from this preview. */
  content(id: string): Promise<SiteContent>;
  remove(id: string): Promise<void>;
}

export interface PreviewsOptions {
  store: Store;
  contents: ContentStore;
  reader: WebsiteReader;
  pricingPath?: (siteUrl: string) => string | undefined;
  pricingEvidence?: (content: SiteContent) => Promise<PreviewPriceEvidence[]>;
  places: Places;
  allowLoopback: boolean;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

export function createPreviews(options: PreviewsOptions): Previews {
  const { store, contents, reader, places, allowLoopback, now, sleep } = options;

  /** Only the home page counts, so an address cannot carry anything private and people share one preview. */
  function readAddress(input: string): string {
    const text = input.trim();
    const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
    if (text.length > 2_000 || !URL.canParse(full)) {
      throw new XvoisError("INVALID_URL", "Enter a website address, for example yourshop.com.");
    }
    return `${parseVerifiableSite(full, { allowLoopback }).origin}/`;
  }

  const rules = (client: string): Rule[] => {
    const slow = "You have read many websites. Try again later.";
    const key = clientKey(client);
    return [
      { key: `preview hour ${key}`, max: 10, windowMs: HOUR_MS, message: slow },
      { key: `preview day ${key}`, max: 30, windowMs: DAY_MS, message: slow },
      { key: "preview all", max: 1_000, windowMs: DAY_MS, message: "XVOIS has read many websites today. Try again tomorrow." },
    ];
  };

  async function read(id: string): Promise<{ record: PreviewRecord; content: SiteContent }> {
    if (!PREVIEW_ID.test(id)) throw gone();
    const record = await store.get<PreviewRecord>(PREVIEWS, id);
    if (!record || record.expiresAt <= now()) throw gone();
    const content = await contents.read(record.contentId);
    if (!content) throw gone();
    return { record, content };
  }

  async function show(id: string): Promise<Preview> {
    const { record, content } = await read(id);
    return {
      id,
      domain: record.domain,
      host: record.host,
      name: content.name,
      ...(content.manual ? { manual: true } : {}),
      pages: content.pages.map(pageItem),
      offers: content.offers.map((offer) => offerItem(offer, content.pages)),
      ...(record.pricingEvidence?.length ? { pricingEvidence: record.pricingEvidence } : {}),
      skipped: content.skipped,
      expiresAt: new Date(record.expiresAt).toISOString(),
    };
  }

  /** Either a preview that others just made, or the right to read the address, or a sign to wait for who is reading. */
  function claim(addressKey: string): Promise<{ previewId: string } | { token: string } | undefined> {
    return store.transaction(async (tx) => {
      const at = now();
      const shared = (await tx.get<SharedAddress>(SHARED, addressKey)) ?? {};
      if (shared.previewId && shared.readAt !== undefined && at - shared.readAt < SHARED_MS) return { previewId: shared.previewId };
      if (shared.reading && shared.reading.until > at) return undefined;
      const token = randomId();
      tx.set(SHARED, addressKey, { ...shared, reading: { token, until: at + PLACE_MS } });
      return { token };
    });
  }

  function finish(addressKey: string, token: string, previewId?: string): Promise<void> {
    return store.transaction(async (tx) => {
      const shared = await tx.get<SharedAddress>(SHARED, addressKey);
      if (previewId) tx.set(SHARED, addressKey, { previewId, readAt: now() });
      else if (shared?.reading?.token === token) {
        if (shared.previewId) tx.set(SHARED, addressKey, { previewId: shared.previewId, readAt: shared.readAt });
        else tx.delete(SHARED, addressKey);
      }
    });
  }

  function readWebsite(address: string) {
    return places.run(async () => {
      const pricingPath = options.pricingPath?.(address);
      const content = await reader.read(address, pricingPath ? { pricingPath } : undefined);
      const pricingEvidence = await options.pricingEvidence?.(content);
      return { content, pricingEvidence };
    });
  }

  async function makeNew(address: string, addressKey: string, client: string, manual: boolean): Promise<string> {
    await countUse(store, now(), rules(client));
    const blank = (): SiteContent => ({
      manual: true,
      siteUrl: address,
      name: new URL(address).hostname,
      lookalike: false,
      readAt: new Date(now()).toISOString(),
      pages: [],
      offers: [],
      skipped: [],
    });
    const { content, pricingEvidence } = manual ? { content: blank(), pricingEvidence: undefined } : await readWebsite(address);
    const { host, domain } = parseVerifiableSite(content.siteUrl, { allowLoopback });
    const expiresAt = now() + PREVIEW_MS;
    const id = timedId(expiresAt, randomId());
    const { pricingPage: _pricingPage, ...catalog } = content;
    const contentId = await contents.write(catalog, `preview:${id}`);
    const record: PreviewRecord = {
      domain,
      host,
      contentId,
      addressKey,
      expiresAt,
      ...(pricingEvidence?.length ? { pricingEvidence } : {}),
    };
    await store.transaction(async (tx) => tx.set(PREVIEWS, id, record));
    return id;
  }

  return {
    async make({ url, client, manual = false }) {
      const address = readAddress(url);
      const addressKey = createHash("sha256")
        .update(manual ? `manual:${address}` : address)
        .digest("hex");
      for (let tries = 0; tries < 120; tries += 1) {
        const turn = await claim(addressKey);
        if (turn && "previewId" in turn) return show(turn.previewId);
        if (turn) {
          let previewId: string | undefined;
          try {
            previewId = await makeNew(address, addressKey, client, manual);
          } finally {
            await finish(addressKey, turn.token, previewId);
          }
          return show(previewId);
        }
        await sleep(500);
      }
      throw new XvoisError("RATE_LIMITED", "This website is being read right now. Try again in a minute.");
    },
    get: show,
    async ask(id, question) {
      const { content } = await read(id);
      const { answered, text, sources } = await answerQuestion(question, content, content.name);
      return { answered, text, sources };
    },
    content: async (id) => (await read(id)).content,
    async remove(id) {
      const record = await store.get<PreviewRecord>(PREVIEWS, id);
      if (!record) return;
      await store.transaction(async (tx) => {
        const shared = await tx.get<SharedAddress>(SHARED, record.addressKey);
        tx.delete(PREVIEWS, id);
        if (shared?.previewId === id && !shared.reading) tx.delete(SHARED, record.addressKey);
      });
      await contents.remove(record.contentId);
    },
  };
}
