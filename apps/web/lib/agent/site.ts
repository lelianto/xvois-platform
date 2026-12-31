import { AgentError, type AgentNetwork, isRecord, type PartnerRef, parseNetwork, selectNetwork } from "./network";
import { offersForModel, parsePublishedOffers } from "./offers";
import { allowedPeersOf } from "./partner";
import type { PageTool } from "./run";
import { createSellerTools, type SellerToolsOptions } from "./seller-tools";
import { quoteAction, requestQuote } from "../../public/bridge/bridge-actions.js";

export const SITE_NETWORK_NAME = "xvois_com";

/** This site's own published agent, read from the same public files other sites read. */
export interface SiteAgent {
  network: AgentNetwork;
  allowedPeers: string[];
  partners: PartnerRef[];
  tools: Record<string, PageTool>;
}

export const MAX_PAGE_CHARS = 6000;

async function readOwn(path: string): Promise<Response> {
  const response = await fetch(path, { cache: "no-store" }).catch(() => null);
  if (!response?.ok) throw new AgentError("TOOL_FAILED", `${path} could not be read. Reload the page, then try again.`);
  return response;
}

async function readOwnJson(path: string): Promise<unknown> {
  const response = await readOwn(path);
  return response.json().catch(() => {
    throw new AgentError("TOOL_FAILED", `${path} is not valid JSON.`);
  });
}

/** The text of the home page, without the chat (nothing the visitor typed) and without the made-up examples. */
export function homePageText(page: Document): string {
  for (const element of page.querySelectorAll("script, style, [data-agent-chat], [data-example], [data-home-visual]")) element.remove();
  const blocks = [...page.querySelectorAll("main h1, main h2, main h3, main p, main li")].map((element) =>
    (element.textContent ?? "").replace(/\s+/g, " ").trim(),
  );
  return blocks.filter(Boolean).join("\n");
}

/** Reads the page as the server sends it. */
async function readHomePage(): Promise<string> {
  const page = new DOMParser().parseFromString(await (await readOwn("/")).text(), "text/html");
  return homePageText(page).slice(0, MAX_PAGE_CHARS);
}

export async function loadSiteAgent(options: SellerToolsOptions): Promise<SiteAgent> {
  const [manifest, links] = await Promise.all([readOwnJson("/agent-manifest.json"), readOwnJson("/links.json")]);
  const entry = selectNetwork(manifest, SITE_NETWORK_NAME);
  const bound = isRecord(links) && isRecord(links.networks) ? links.networks[SITE_NETWORK_NAME] : undefined;
  const network = parseNetwork(await readOwnJson(`/${entry.file}`), {
    name: entry.name,
    frontMan: entry.frontMan,
    links: isRecord(bound) ? (bound as Record<string, string>) : {},
  });
  const site = isRecord(manifest) && isRecord(manifest.xvois) && isRecord(manifest.xvois.site) ? String(manifest.xvois.site.url) : "";
  const host = URL.canParse(site) ? new URL(site).host : window.location.host;
  return {
    network,
    allowedPeers: allowedPeersOf(manifest),
    partners: network.agents.get(entry.frontMan)?.tools.flatMap((tool) => tool.partner ?? []) ?? [],
    tools: {
      ...createSellerTools(options),
      request_quote: {
        description: quoteAction.description,
        parameters: quoteAction.inputSchema,
        run: async (args) => {
          try {
            return { content: JSON.stringify(await requestQuote(args)), summary: "Requested a signed quote" };
          } catch {
            throw new AgentError("TOOL_FAILED", "This offer could not be quoted.");
          }
        },
      },
      list_published_offers: {
        description: "Lists the offers and prices XVOIS publishes on this site.",
        run: async () => {
          const published = parsePublishedOffers(await readOwnJson("/.well-known/xvois-offers.json"), { host, now: Date.now() });
          const count = published.offers.length;
          return {
            content: offersForModel(`https://${host}`, published),
            summary: `Read this site's published offers: ${count === 0 ? "none" : count}`,
          };
        },
      },
      read_site_overview: {
        description: "Reads the text of the XVOIS home page: what XVOIS is, who it is for and how it works.",
        run: async () => ({
          content: JSON.stringify({ page: `https://${host}/`, text: await readHomePage() }),
          summary: "Read the home page",
        }),
      },
    },
  };
}
