/**
 * Builds a static deploy folder for M1 live checks from a compiled XVOIS bundle.
 *
 * Usage:
 *   npx tsx scripts/prepare_m1_deploy.ts out/shop.example out/deploy/shop.example
 *
 * Output: agent-manifest.json, links.json, <name>.network.json, offers.json,
 * .well-known/xvois-offers.json (Tier 0 public view, same filter as `xvois serve`),
 * and `_headers` for Cloudflare Pages / Netlify CORS.
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

interface OfferLike {
  schemaVersion?: string;
  id: string;
  title: string;
  status: string;
  price: unknown;
  availability: unknown;
  observedAt: string;
  validUntil: string;
}

interface ManifestLike {
  name?: string;
  hocon?: string;
  networks?: Array<{ hocon?: string }>;
  xvois?: { site?: { url?: string; title?: string } };
}

function fail(message: string): never {
  console.error(`ERROR: ${message}`);
  process.exit(1);
}

async function readText(filePath: string): Promise<string | undefined> {
  try {
    return await readFile(filePath, "utf8");
  } catch {
    return undefined;
  }
}

async function main(): Promise<void> {
  const [bundleArg, outArg] = process.argv.slice(2);
  if (!bundleArg || !outArg) {
    fail("Usage: npx tsx scripts/prepare_m1_deploy.ts <bundle-dir> <deploy-dir>");
  }
  const bundleDir = resolve(bundleArg);
  const outDir = resolve(outArg);

  const manifestRaw = await readText(join(bundleDir, "agent-manifest.json"));
  if (!manifestRaw) fail(`agent-manifest.json not found in ${bundleDir}`);
  let manifest: ManifestLike;
  try {
    manifest = JSON.parse(manifestRaw) as ManifestLike;
  } catch {
    fail("agent-manifest.json is not valid JSON");
  }

  const networkFiles = new Set<string>();
  if (manifest.hocon) networkFiles.add(basename(manifest.hocon));
  for (const entry of manifest.networks ?? []) {
    if (entry.hocon) networkFiles.add(basename(entry.hocon));
  }
  if (networkFiles.size === 0) fail("agent-manifest.json has no network file");
  if (!manifest.xvois?.site?.url || !manifest.xvois.site.title) fail("manifest has no site url or title");

  await rm(outDir, { recursive: true, force: true });
  await mkdir(join(outDir, ".well-known"), { recursive: true });

  const copied: string[] = [];
  const copy = async (name: string): Promise<void> => {
    const content = await readText(join(bundleDir, name));
    if (content === undefined) fail(`missing bundle file: ${name}`);
    await writeFile(join(outDir, name), content, "utf8");
    copied.push(name);
  };

  await copy("agent-manifest.json");
  await copy("links.json");
  for (const network of networkFiles) await copy(network);
  if ((await readText(join(bundleDir, "offers.json"))) !== undefined) await copy("offers.json");

  const offersRaw = (await readText(join(bundleDir, "offers.json"))) ?? "[]";
  let offers: OfferLike[];
  try {
    const parsed = JSON.parse(offersRaw) as unknown;
    offers = Array.isArray(parsed) ? (parsed as OfferLike[]) : [];
  } catch {
    fail("offers.json is not valid JSON");
  }
  const nowMs = Date.now();
  const publicOffers = offers
    .filter((offer) => offer.status !== "disabled" && Date.parse(offer.validUntil) > nowMs)
    .map((offer) => ({
      id: offer.id,
      title: offer.title,
      price: offer.price,
      availability: offer.availability,
      observedAt: offer.observedAt,
      validUntil: offer.validUntil,
    }));
  const offersPayload = {
    schemaVersion: offers[0]?.schemaVersion ?? "0.2.0",
    site: { url: manifest.xvois.site.url, title: manifest.xvois.site.title },
    offers: publicOffers,
  };
  await writeFile(join(outDir, ".well-known", "xvois-offers.json"), `${JSON.stringify(offersPayload, null, 2)}\n`, "utf8");
  copied.push(".well-known/xvois-offers.json");

  const headerBlock = (path: string, contentType: string): string =>
    [
      path,
      "  Access-Control-Allow-Origin: *",
      "  Access-Control-Allow-Methods: GET, OPTIONS",
      "  Access-Control-Allow-Headers: *",
      `  Content-Type: ${contentType}`,
      "  Cache-Control: no-store",
    ].join("\n");

  const headerPaths = [...new Set([...copied, "/agent-manifest.json", "/links.json", "/offers.json", "/.well-known/xvois-offers.json"])];
  const headers = headerPaths
    .map((file) => headerBlock(file.startsWith("/") ? file : `/${file}`, "application/json; charset=utf-8"))
    .join("\n\n");
  await writeFile(join(outDir, "_headers"), `${headers}\n`, "utf8");

  console.log(`Site: ${manifest.xvois.site.url}`);
  console.log(`Deploy folder: ${outDir}`);
  for (const file of [...copied, "_headers"]) console.log(`  - ${file}`);
  console.log(`Tier 0 offers published: ${publicOffers.length} of ${offers.length}`);
}

void main();
