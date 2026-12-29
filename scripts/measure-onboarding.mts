// Measures how much of an agent XVOIS fills in by itself on real websites. It reads public pages and makes no model calls.
// Usage: npx tsx scripts/measure-onboarding.mts [domain ...]   Without a domain it takes fixtures/onboarding-sites.json.
import { readFile } from "node:fs/promises";
import { billingUnitSchema, isDirectlyPriced, moneySchema } from "../packages/compiler/src/index.js";
import { createWebsiteReader } from "../packages/onboarding/src/index.js";
import { z } from "zod";

const AT_ONCE = 6;
const given = process.argv.slice(2);
const expectedPath = given[0] === "--expected" ? given.splice(0, 2)[1] : undefined;
const reference = z.record(z.string(), z.array(z.object({
  title: z.string(),
  amount: moneySchema,
  billingUnit: billingUnitSchema,
})));
const expected = expectedPath ? reference.parse(JSON.parse(await readFile(expectedPath, "utf8"))) : undefined;
const sites = given.length > 0 ? given : expected ? Object.keys(expected) : (JSON.parse(await readFile("fixtures/onboarding-sites.json", "utf8")) as string[]);
const reader = createWebsiteReader();

async function measure(site: string) {
  const started = Date.now();
  const seconds = () => Math.round((Date.now() - started) / 1000);
  try {
    const { pages, offers, foundLinks = [] } = await reader.read(`https://${site}/`);
    const ready = offers.filter(isDirectlyPriced);
    const best = foundLinks[0];
    const outcomes = expected?.[site]?.map(({ title, amount, billingUnit }) => {
      const matching = ready.filter((offer) => offer.title.toLowerCase() === title.toLowerCase());
      const correct = matching.some(({ price }) =>
        price.amount?.currency === amount.currency && price.amount.amount === amount.amount && price.billingUnit === billingUnit,
      );
      return { title, status: correct ? "correct" : matching.length ? "different" : "missing" };
    });
    return {
      site,
      pages: pages.length,
      prices: ready.length,
      taxUnknown: ready.filter(({ price }) => price.tax.treatment === "unknown").length,
      link: !best ? "none" : best.elsewhere ? "offered" : "filled in",
      best: best ? `${best.to} (${best.label})` : "",
      others: foundLinks.slice(1).map(({ to }) => to),
      seconds: seconds(),
      ...(outcomes ? { outcomes } : {}),
    };
  } catch (error) {
    return { site, failed: (error as { code?: string }).code ?? String(error), seconds: seconds() };
  }
}

const waiting = [...sites];
const results: Array<Awaited<ReturnType<typeof measure>>> = [];
await Promise.all(
  Array.from({ length: AT_ONCE }, async () => {
    for (let site = waiting.shift(); site; site = waiting.shift()) results.push(await measure(site));
  }),
);
results.sort((a, b) => sites.indexOf(a.site) - sites.indexOf(b.site));
for (const result of results) console.log(JSON.stringify(result));

const read = results.flatMap((result) => ("failed" in result ? [] : [result]));
const times = read.map(({ seconds }) => seconds).sort((a, b) => a - b);
const count = (test: (result: (typeof read)[number]) => boolean) => `${read.filter(test).length} of ${read.length}`;
console.log(`\nRead: ${read.length} of ${results.length}. Middle reading time: ${times[Math.floor(times.length / 2)] ?? "-"} s.`);
console.log(`With a price that can be approved: ${count(({ prices }) => prices > 0)}.`);
console.log(`Buy link filled in: ${count(({ link }) => link === "filled in")}. Only offered: ${count(({ link }) => link === "offered")}.`);
console.log(`Tax said for every price: ${count(({ prices, taxUnknown }) => prices > 0 && taxUnknown === 0)}.`);
if (expected) {
  const outcomes = read.flatMap((result) => result.outcomes ?? []);
  const correct = outcomes.filter(({ status }) => status === "correct").length;
  const checks = sites.reduce((sum, site) => sum + (expected[site]?.length ?? 0), 0);
  console.log(`Correct, among reviewed prices: ${correct} of ${checks}.`);
  if (correct < checks) process.exitCode = 1;
}
