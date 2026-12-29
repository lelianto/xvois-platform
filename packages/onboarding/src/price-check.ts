import type { AuditLog } from "@xvois/identity";
import { XvoisError } from "@xvois/shared";
import type { Store } from "@xvois/store";
import { offerFingerprint } from "@xvois/trust";
import type { SiteContent } from "./content-store.js";
import type { Places } from "./limits.js";
import { SITES, type SiteRecord, validContent } from "./site-record.js";
import type { SiteTools } from "./site-service.js";
import { isOwnerOffer } from "./statements.js";
import type { WebsiteReader } from "./website-reader.js";

/** Buyers who ask for the same price shortly after each other share one look at the website. */
const CONFIRMED_MS = 5 * 60_000;
const MAX_CONFIRMED = 1_000;
const HOUR_MS = 3_600_000;

export interface PriceToSign {
  siteId: string;
  offerId: string;
  /** Of the approved price that will be signed. */
  fingerprint: string;
}

/**
 * Looks at the website itself before a price is signed. Throws `OFFER_INVALID` when the website shows another price now, and
 * `OFFER_STALE` when it cannot be read. A price that only the owner gave is not on the website, so the approval is enough.
 */
export type ConfirmPrice = (price: PriceToSign) => Promise<void>;

const changed = () =>
  new XvoisError(
    "OFFER_INVALID",
    "This price changed on the seller's website. It can be signed again after the owner approves the new one.",
  );
const unconfirmed = () =>
  new XvoisError(
    "OFFER_STALE",
    "XVOIS could not check this price on the seller's website, so it did not sign it. Try again in a few minutes.",
  );

export function createPriceCheck(options: {
  store: Store;
  audit: AuditLog;
  tools: Pick<SiteTools, "look" | "readAgain">;
  /** Reads little: the home page and the page that the price comes from. */
  reader: WebsiteReader;
  places: Places;
  now: () => number;
}): ConfirmPrice {
  const { store, audit, tools, reader, places, now } = options;
  const confirmed = new Map<string, number>();
  const running = new Map<string, Promise<void>>();

  const find = (site: SiteRecord, content: SiteContent, { offerId, fingerprint }: PriceToSign) =>
    validContent(site, content, now()).offers.find((offer) => offer.id === offerId && offerFingerprint(offer) === fingerprint);

  /** The website did not answer, or not in time. Anything else is a problem of XVOIS. */
  function refuse(error: unknown): never {
    throw error instanceof XvoisError ? unconfirmed() : error;
  }

  async function check(price: PriceToSign): Promise<void> {
    const from = await store.get<SiteRecord>(SITES, price.siteId);
    if (!from) throw changed();
    const { situation, content } = await tools.look(from);
    const site = situation.record;
    const offer = find(site, content, price);
    if (!offer) throw changed();
    if (isOwnerOffer(offer)) return;

    const since = now();
    const quick = await places.run(() => reader.read(site.siteUrl, { needed: [offer.source.url] })).catch(refuse);
    if (quick.siteUrl === site.siteUrl && find(site, quick, price)) return;

    // Another price, or one that shows only when all pages are read. The full reading decides, and tells the owner.
    const message = "This website was read many times.";
    const rules = [{ key: `confirm ${price.siteId}`, max: 6, windowMs: HOUR_MS, message }];
    const again = await tools.readAgain(site, rules).catch(refuse);
    if (again.lost > 0) {
      const actor = { kind: "system" as const, accountId: site.accountId };
      await audit.record({ actor, action: "sites.refresh", target: site.domain, result: "ok", detail: `${again.lost} changed` });
    }
    const latest = await tools.look(again.record);
    const found = find(latest.situation.record, latest.content, price);
    if (!found) throw changed();
    // The page did not answer, so its price was taken over from an earlier reading.
    if (Date.parse(found.observedAt) < since) throw unconfirmed();
  }

  return async (price) => {
    const key = `${price.siteId} ${price.offerId} ${price.fingerprint}`;
    const at = confirmed.get(key);
    if (at !== undefined && now() - at < CONFIRMED_MS) return;
    let checking = running.get(key);
    if (!checking) {
      checking = check(price)
        .then(() => {
          confirmed.delete(key);
          confirmed.set(key, now());
          const oldest = confirmed.keys().next().value;
          if (confirmed.size > MAX_CONFIRMED && oldest !== undefined) confirmed.delete(oldest);
        })
        .finally(() => running.delete(key));
      running.set(key, checking);
    }
    await checking;
  };
}
