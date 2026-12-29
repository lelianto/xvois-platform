/**
 * Compares the prices in deploy/sellers/<domain> with the seller's live site. Exits with 1 when they differ or
 * expire soon. It changes nothing.
 *
 *   npx tsx scripts/check_seller_prices.ts example.com
 */
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compileSite } from "../apps/cli/src/pipeline.js";
import { comparePrices } from "../apps/cli/src/price-check.js";
import type { Offer } from "../packages/compiler/src/index.js";

async function main(): Promise<void> {
  const domain = process.argv[2] ?? "";
  if (!/^[a-z0-9.-]+$/.test(domain)) throw new Error("Give the seller's domain, for example example.com.");
  const folder = resolve(dirname(fileURLToPath(import.meta.url)), "../deploy/sellers", domain);
  const published = JSON.parse(await readFile(join(folder, "offers.json"), "utf8")) as Offer[];
  const { offers } = await compileSite(`https://${domain}/`, {});
  const problems = comparePrices({ published, current: offers, now: Date.now() });
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) process.exitCode = 1;
  else console.log(`The ${published.length} published offers match ${domain}.`);
}

await main();
