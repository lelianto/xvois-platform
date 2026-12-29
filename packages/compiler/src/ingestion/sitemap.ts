import { safeFetchHtml, type SafeFetchOptions } from "./fetch.js";

function sameOrigin(url: string, origin: string): boolean {
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
}

export function parseSitemapUrls(body: string, origin: string, limit: number): string[] {
  const urls: string[] = [];
  const pattern = /<loc>\s*([^<\s]+)\s*<\/loc>/gi;
  let match = pattern.exec(body);
  while (match) {
    const raw = match[1] ?? "";
    try {
      const resolved = new URL(raw.replace(/&amp;/g, "&"));
      if (sameOrigin(resolved.toString(), origin) && !/\.xml$/i.test(resolved.pathname) && !urls.includes(resolved.toString())) {
        urls.push(resolved.toString());
      }
    } catch {
      // Ignore malformed loc entries.
    }
    if (urls.length >= limit) break;
    match = pattern.exec(body);
  }
  return urls;
}

/** Fetches robots-declared sitemaps (or /sitemap.xml) and returns same-origin page URLs. */
export async function fetchSitemapSeeds(
  origin: string,
  sitemaps: string[],
  fetchOptions: SafeFetchOptions,
  limit: number,
): Promise<string[]> {
  const candidates: string[] = [];
  for (const raw of sitemaps) {
    try {
      const resolved = new URL(raw, origin).toString();
      if (sameOrigin(resolved, origin) && !candidates.includes(resolved)) candidates.push(resolved);
    } catch {
      // Ignore malformed sitemap URLs.
    }
  }
  const fallback = `${origin}/sitemap.xml`;
  if (!candidates.includes(fallback)) candidates.push(fallback);

  const urls: string[] = [];
  for (const url of candidates.slice(0, 3)) {
    try {
      const page = await safeFetchHtml(url, {
        ...fetchOptions,
        allowedContentTypes: ["application/xml", "text/xml"],
        maxBytes: 500_000,
        maxRedirects: 2,
      });
      for (const found of parseSitemapUrls(page.body, origin, limit)) {
        if (!urls.includes(found)) urls.push(found);
      }
    } catch {
      // Missing or malformed sitemaps never block the crawl.
    }
    if (urls.length >= limit) break;
  }
  return urls.slice(0, limit);
}
