import type { AuditLog, Mailer } from "@xvois/identity";
import type { ExcerptSelector } from "@xvois/runtime";
import type { Store } from "@xvois/store";
import { XvoisError } from "@xvois/shared";
import type { SiteClaims } from "@xvois/trust";
import { createContentStore } from "./content-store.js";
import type { SiteService } from "./contract.js";
import { createDailyJob, type DailyResult } from "./daily.js";
import { createGlances, type Glances } from "./glances.js";
import { clientKey, countUse, createPlaces, DAY_MS } from "./limits.js";
import { createLiveSites, type LiveSites } from "./live-sites.js";
import { createPreviews, type PreviewsOptions } from "./previews.js";
import { type ConfirmPrice, createPriceCheck } from "./price-check.js";
import { createSafety, type Safety } from "./reports.js";
import { createResults, type Results } from "./results.js";
import { createSiteService } from "./site-service.js";
import type { WebsiteReader } from "./website-reader.js";

export interface SitesOptions {
  store: Store;
  /** Needs the same `allowLoopback`. */
  claims: SiteClaims;
  audit: AuditLog;
  reader: WebsiteReader;
  /** For buyers, who wait for several websites at once. Without it they get the reader of owners. */
  quickReader?: WebsiteReader;
  /** Looks at one price before it is signed. Without it that is the reader of owners. */
  priceReader?: WebsiteReader;
  pricingPath?: PreviewsOptions["pricingPath"];
  pricingEvidence?: PreviewsOptions["pricingEvidence"];
  mailer: Mailer;
  /** The mail address of an account. */
  contactOf: (accountId: string) => Promise<string | undefined>;
  /** Without a slash at the end. */
  publicUrl: string;
  operatorEmail?: string;
  /** Only for local tests. See `testAidFromEnv`. */
  allowLoopback?: boolean;
  model?: (seller: string) => ExcerptSelector;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Websites that are read at the same time, on all servers together. */
  places?: number;
  refreshMs?: number;
  maxSites?: number;
  onError?: (error: unknown) => void;
}

/** Everything about the sites of owners, on one store. */
export interface Sites extends Safety {
  service: SiteService;
  /** For visitors and other agents. */
  live: LiveSites;
  /** For buyers who search: websites that have not joined. */
  glances: Glances;
  /** Must be called before a price is signed. */
  confirmPrice: ConfirmPrice;
  /** For the server that answers visitors and other agents. */
  results: Pick<Results, "add">;
  /** A browser says that somebody opened a buy link. Anybody can say so, which is why it is limited. */
  click(input: { domain: string; client: string }): Promise<void>;
  /** One bounded step of the daily work. Safe to repeat, and to run twice at once. */
  daily(): Promise<DailyResult>;
  /**
   * Removes every site of an account and gives its domains free. For deleting an account: the caller has checked the right,
   * and the account cannot make a site after this. Safe to repeat.
   */
  removeAccountSites(accountId: string): Promise<void>;
}

export function createSites(options: SitesOptions): Sites {
  const { store, claims, audit, reader, allowLoopback = false } = options;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const report = options.onError ? { onError: options.onError } : {};
  const contents = createContentStore(store, now);
  const places = createPlaces({ store, now, sleep, places: options.places ?? 4 });
  const previews = createPreviews({
    store,
    contents,
    reader,
    places,
    allowLoopback,
    now,
    sleep,
    pricingEvidence: options.pricingEvidence,
    pricingPath: options.pricingPath,
  });
  const results = createResults({ store, now, ...report });
  const tools = createSiteService({
    store,
    claims,
    audit,
    contents,
    previews,
    reader,
    places,
    results,
    publicUrl: options.publicUrl,
    allowLoopback,
    now,
    ...(options.model ? { model: options.model } : {}),
  });
  const live = createLiveSites({
    store,
    claims,
    contents,
    allowLoopback,
    now,
    ...report,
    ...(options.refreshMs !== undefined ? { refreshMs: options.refreshMs } : {}),
  });
  return {
    service: tools.service,
    results,
    async click({ domain, client }) {
      const site = await live.find(domain);
      if (!site?.approved().buyLinks) return;
      const message = "Too many clicks.";
      try {
        await countUse(store, now(), [
          { key: `click ${clientKey(client)} ${site.id}`, max: 10, windowMs: 3_600_000, message },
          { key: `click ${site.id}`, max: 2_000, windowMs: DAY_MS, message },
        ]);
      } catch (error) {
        // The buyer is already on the way. Only the number stays as it is.
        if (error instanceof XvoisError && error.code === "RATE_LIMITED") return;
        throw error;
      }
      await results.add(site.id, "page", ["clicks"]);
    },
    removeAccountSites: tools.removeAccountSites,
    live,
    glances: createGlances({
      store,
      reader: options.quickReader ?? reader,
      // Counted apart, so a busy search never keeps an owner waiting.
      // Three, because the server has one processor: more at once only makes each of them slower.
      places: createPlaces({ store, now, sleep, places: 3, name: "glances", tries: 60 }),
      allowLoopback,
      now,
    }),
    confirmPrice: createPriceCheck({
      store,
      audit,
      tools,
      reader: options.priceReader ?? reader,
      places: createPlaces({ store, now, sleep, places: 2, name: "prices" }),
      now,
    }),
    daily: createDailyJob({
      store,
      claims,
      audit,
      contents,
      previews,
      sites: tools,
      mailer: options.mailer,
      contactOf: options.contactOf,
      publicUrl: options.publicUrl,
      now,
      ...report,
      ...(options.operatorEmail ? { operatorEmail: options.operatorEmail } : {}),
      ...(options.maxSites !== undefined ? { maxSites: options.maxSites } : {}),
    }),
    ...createSafety({ store, claims, audit, allowLoopback, now }),
  };
}
