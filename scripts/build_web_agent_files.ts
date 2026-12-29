/**
 * Rebuilds the public agent files of xvois.com in apps/web/public from the site's own pages.
 *
 * Usage, with the built site running:
 *   npm run build:web
 *   npm run start -w @xvois/web -- -p 3000
 *   npx tsx scripts/build_web_agent_files.ts http://127.0.0.1:3000 [partners.json]
 *
 * It reads the pages from the given address and writes them as https://xvois.com. It links no other site, unless the
 * second argument names a file with a list of partners: [{ "name": "shop", "label": "Shop", "url": "https://shop.example/shop_example" }].
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compileSite } from "../apps/cli/src/pipeline.js";
import { OFFERS_SCHEMA_VERSION } from "../packages/compiler/src/index.js";
import {
  type AgentManifest,
  buildOawArtifacts,
  type NetworkDefinition,
  type PartnerLink,
  validateOawArtifacts,
} from "../packages/protocol-adapters/src/index.js";

const SITE = "https://xvois.com/";
/** A tool this site's page adds to the generated ones. It lets the agent read the home page. */
const OVERVIEW = "read_site_overview";
/** Tools with which the agent asks the agents of sellers. The page asks the visitor before `request_deal`. */
const SELLER_TOOLS = ["find_sellers", "list_seller_offers", "price_deal", "request_deal"];
const PUBLIC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../apps/web/public");

async function main(): Promise<void> {
  const from = new URL(process.argv[2] ?? "http://127.0.0.1:3000");
  const partners = process.argv[3] ? (JSON.parse(await readFile(process.argv[3], "utf8")) as PartnerLink[]) : [];
  const site = await compileSite(SITE, {
    maxPages: 1, // The home page only. The quote desk shows a seller's prices, which are not offers of XVOIS.
    resolver: async () => ["93.184.215.14"], // Any public address: requests go to `from` below.
    fetchImpl: async (url, init) => {
      const target = new URL(url);
      if (target.origin !== new URL(SITE).origin) throw new Error(`Unexpected address: ${url}`);
      const response = await fetch(new URL(target.pathname + target.search, from), init);
      // The compiler records the address it is told, so the local address stays out of the published files.
      return { url, status: response.status, headers: response.headers, text: () => response.text() };
    },
  });
  if (site.bundle.networkName !== "xvois_com") throw new Error(`Unexpected network name: ${site.bundle.networkName}`);
  if (site.offers.length > 0) throw new Error("The home page now shows prices. Decide which offers to publish before you run this script.");

  site.bundle.site.title = "XVOIS"; // The page title is a sentence; agents need the name.
  const { files } = buildOawArtifacts(site.bundle, { partners });
  const manifest = JSON.parse(files["agent-manifest.json"] ?? "") as AgentManifest;
  const network = JSON.parse(files[manifest.hocon] ?? "") as NetworkDefinition;
  const front = network.tools.find((tool) => tool.name === manifest.front_man);
  if (!front?.tools || !front.instructions) throw new Error("The generated network has no front agent.");
  front.tools.splice(2, 0, OVERVIEW, "website_request_quote", ...SELLER_TOOLS);
  front.instructions += `\nTo answer what XVOIS is or does, call ${OVERVIEW} first.`;
  front.instructions +=
    "\nFor the price of a quantity, or of a year in advance, at a seller: find_sellers, then list_seller_offers, then price_deal. Say what `better` asks the buyer to commit to. Call request_deal only when the visitor wants to go on.";
  network.tools.push({ name: OVERVIEW, toolbox: OVERVIEW });
  network.tools.push({ name: "website_request_quote", toolbox: "request_quote" });
  for (const name of SELLER_TOOLS) network.tools.push({ name, toolbox: name });
  manifest.actions.agentTools.push(OVERVIEW, "request_quote", ...SELLER_TOOLS);
  manifest.actions.effects = {
    read: manifest.actions.agentTools.filter((name) => name !== "request_deal"),
    irreversible: ["request_deal"],
  };
  manifest.actions.bridge = "./bridge/action-bridge.html";
  files["agent-manifest.json"] = JSON.stringify(manifest, null, 2);
  files[manifest.hocon] = JSON.stringify(network, null, 2);

  const check = validateOawArtifacts(files);
  if (!check.ok) throw new Error(check.issues.join("\n"));
  const publicOffers = { schemaVersion: OFFERS_SCHEMA_VERSION, site: site.bundle.site, offers: [] };
  const output: Record<string, string | undefined> = {
    "agent-manifest.json": files["agent-manifest.json"],
    [manifest.hocon]: files[manifest.hocon],
    "links.json": files["links.json"],
    "offers.json": files["offers.json"],
    ".well-known/xvois-offers.json": JSON.stringify(publicOffers, null, 2),
  };
  for (const [name, content] of Object.entries(output)) {
    const path = join(PUBLIC_DIR, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${content}\n`, "utf8");
    console.log(path);
  }
}

await main();
