import type { MetadataRoute } from "next";
import { BUYER_SETUP, SELLER_SETUP, UCP_GUIDE } from "../site-nav";
import { logError } from "./log";

/** Pages that anybody may open. Pages of an account are left out. */
const FIXED = [
  "/",
  "/vois",
  "/agents",
  "/quote-desk",
  "/sites/new",
  "/developers",
  BUYER_SETUP.href,
  SELLER_SETUP.href,
  UCP_GUIDE.href,
  "/privacy",
];
/** Nothing here for search engines or assistants. `/a2a` and `/mcp` stay open, because assistants call them. */
const CLOSED = ["/api/", "/oauth/", "/account", "/actions"];

interface Directory {
  live(): Promise<ReadonlyArray<{ domain: string }>>;
}

/** Every live agent has a place here, so no seller needs to be added by hand. */
export async function siteMap(
  siteUrl: string,
  sellers: Directory,
  onError: (error: unknown) => void = (error) => logError("the site map has no agents", error),
): Promise<MetadataRoute.Sitemap> {
  let agents: string[] = [];
  try {
    agents = (await sellers.live()).map(({ domain }) => `/agents/${domain}`);
  } catch (error) {
    onError(error);
  }
  return [...new Set([...FIXED, ...agents])].map((path) => ({ url: `${siteUrl}${path}` }));
}

export function robotsFile(siteUrl: string): MetadataRoute.Robots {
  return { rules: { userAgent: "*", allow: "/", disallow: CLOSED }, sitemap: `${siteUrl}/sitemap.xml` };
}
