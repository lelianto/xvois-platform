import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { Account } from "@xvois/identity";
import { createIsolatedReader, createSites, type Sites, type SitesOptions } from "@xvois/onboarding";
import type { ExcerptSelector } from "@xvois/runtime";
import { logError } from "./log";
import { previewPricingEvidence, previewPricingPath } from "./preview-pricing";

type Parts = Pick<SitesOptions, "store" | "claims" | "audit" | "mailer" | "publicUrl"> & {
  allowLoopback: boolean;
  model?: (seller: string) => ExcerptSelector;
};

/** A buyer sees several websites at once, so each one gets a home page, its prices and the page that was found. */
const QUICK = { maxPages: 3, timeoutMs: 8_000, budgetMs: 20_000, maxRequests: 20 };
/** The home page is always read. The page with the price is read as well, however few pages there may be. */
const ONE_PRICE = { maxPages: 1, timeoutMs: 8_000, budgetMs: 15_000, maxRequests: 12 };
/**
 * Threads that share one processor wait for each other, and that looks like a page that keeps its own thread busy. With one
 * processor and three websites at once, a good website was silent for more than ten seconds.
 */
const STUCK_MS = 15_000;
const SOURCE = "packages/onboarding/src/reader-worker.ts";

/** `npm run build:web` makes one file of it, see scripts/build-reader.mjs. While developing, the source runs as it is. */
function readerScript(env: Record<string, string | undefined>): { script: string; execArgv?: string[] } {
  if (env.NODE_ENV === "production") return { script: resolve(process.cwd(), ".next/reader-worker.mjs") };
  // Next.js runs in apps/web, the tests run in the root.
  const script = [resolve(SOURCE), resolve("../..", SOURCE)].find((path) => existsSync(path)) ?? SOURCE;
  return { script, execArgv: ["--import", "tsx"] };
}

/** The sites of this server. `XVOIS_OPERATOR_EMAIL` gets reports and names that wait for a check. */
export function createSitesFromEnv(env: Record<string, string | undefined>, parts: Parts): Sites {
  const operatorEmail = env.XVOIS_OPERATOR_EMAIL?.trim();
  return createSites({
    ...parts,
    onError: (error) => logError("sites", error),
    reader: createIsolatedReader({ ...readerScript(env), allowLoopback: parts.allowLoopback }),
    quickReader: createIsolatedReader({
      ...readerScript(env),
      allowLoopback: parts.allowLoopback,
      limits: QUICK,
      stuckMs: STUCK_MS,
      totalMs: 30_000,
    }),
    priceReader: createIsolatedReader({
      ...readerScript(env),
      allowLoopback: parts.allowLoopback,
      limits: ONE_PRICE,
      stuckMs: STUCK_MS,
      totalMs: 30_000,
    }),
    pricingPath: (url) => previewPricingPath(url, parts.allowLoopback),
    pricingEvidence: previewPricingEvidence({
      allowLoopback: parts.allowLoopback,
      executablePath: env.CHROME,
      calculators: env.XVOIS_PRICING_CALCULATORS,
    }),
    contactOf: async (accountId) => (await parts.store.get<Account & Record<string, unknown>>("accounts", accountId))?.email,
    ...(operatorEmail ? { operatorEmail } : {}),
  });
}
