import { readElasticPricing } from "../lib/server/elastic-pricing";

const args = process.argv.slice(2);
const volumes = args.length ? args.map(Number) : [2500, 5000, 2500];

try {
  for (const result of await readElasticPricing(volumes, { executablePath: process.env.CHROME })) {
    console.log(JSON.stringify(result));
    if (result.status === "review") process.exitCode = 2;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Pembacaan harga gagal.");
  process.exitCode = 1;
}
