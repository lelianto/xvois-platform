import { extractPage } from "./content/extract.js";
import { discoverSite } from "./discovery/site.js";
import { crawlSite } from "./ingestion/crawl.js";
import { safeFetchHtml, type SafeFetchOptions } from "./ingestion/fetch.js";

export interface ReadinessCheck {
  id: string;
  label: string;
  passed: boolean;
  weight: number;
  detail: string;
}

export interface ReadinessAudit {
  url: string;
  score: number;
  maxScore: number;
  checks: ReadinessCheck[];
}

export interface AuditOptions extends SafeFetchOptions {
  maxPages?: number;
  maxDepth?: number;
  respectRobots?: boolean;
}

async function probeLlmsTxt(origin: string, options: AuditOptions): Promise<{ passed: boolean; detail: string }> {
  try {
    const page = await safeFetchHtml(`${origin}/llms.txt`, {
      fetchImpl: options.fetchImpl,
      resolver: options.resolver,
      allowLoopback: options.allowLoopback,
      timeoutMs: options.timeoutMs,
      allowedContentTypes: ["text/plain", "text/markdown"],
      maxBytes: 200_000,
      maxRedirects: 2,
    });
    if (!page.body.trim()) {
      return { passed: false, detail: "Publish a non-empty /llms.txt map for agents." };
    }
    return { passed: true, detail: `Found /llms.txt with ${page.body.length} characters.` };
  } catch {
    return { passed: false, detail: "Publish /llms.txt with a concise map of pages and capabilities." };
  }
}

/** Deterministic agent-readiness audit built from the same discovery pipeline used by compile. */
export async function auditSite(url: string, options: AuditOptions = {}): Promise<ReadinessAudit> {
  const crawl = await crawlSite(url, {
    fetchImpl: options.fetchImpl,
    resolver: options.resolver,
    allowLoopback: options.allowLoopback,
    timeoutMs: options.timeoutMs,
    maxPages: options.maxPages ?? 3,
    maxDepth: options.maxDepth ?? 1,
    respectRobots: options.respectRobots,
  });
  const pages = crawl.snapshots.map((snapshot) => extractPage(snapshot.html, snapshot.url));
  const home = pages[0];
  if (!home) throw new Error("Audit crawl returned no pages.");
  const origin = new URL(home.url).origin;
  const discovery = await discoverSite({
    startUrl: home.url,
    pages,
    options: {
      robots: crawl.robots,
      fetch: {
        fetchImpl: options.fetchImpl,
        resolver: options.resolver,
        allowLoopback: options.allowLoopback,
        timeoutMs: options.timeoutMs,
      },
    },
  });
  const adapterOk = (name: string): boolean =>
    discovery.report.adapters.some((adapter) => adapter.adapter === name && adapter.status === "ok");
  const llms = await probeLlmsTxt(origin, options);
  const hasWebMcp = crawl.snapshots.some((snapshot) => /\b(modelContext|toolManager)\b/.test(snapshot.html));
  const checks: ReadinessCheck[] = [
    {
      id: "openapi",
      label: "OpenAPI or API catalog",
      passed: adapterOk("openapi") || adapterOk("well-known.api-catalog"),
      weight: 20,
      detail:
        adapterOk("openapi") || adapterOk("well-known.api-catalog")
          ? "Found a machine-readable API description or API catalog."
          : "Publish /openapi.json, a service-desc link, or /.well-known/api-catalog.",
    },
    {
      id: "a2a_card",
      label: "A2A Agent Card",
      passed: adapterOk("well-known.agent-card"),
      weight: 10,
      detail: adapterOk("well-known.agent-card")
        ? "Found an A2A Agent Card."
        : "Publish /.well-known/agent-card.json so other agents can discover this site.",
    },
    {
      id: "xvois_manifest",
      label: "XVOIS manifest",
      passed: adapterOk("xvois-manifest"),
      weight: 10,
      detail: adapterOk("xvois-manifest")
        ? "Found a native /capabilities.json manifest."
        : "Publish a native XVOIS /capabilities.json manifest.",
    },
    {
      id: "llms_txt",
      label: "llms.txt",
      passed: llms.passed,
      weight: 10,
      detail: llms.detail,
    },
    {
      id: "webmcp",
      label: "WebMCP tools",
      passed: hasWebMcp,
      weight: 10,
      detail: hasWebMcp
        ? "Found WebMCP tool registration references in page HTML."
        : "Register browser tools with document.modelContext or window.toolManager.",
    },
    {
      id: "robots",
      label: "robots.txt",
      passed: crawl.robots.present,
      weight: 8,
      detail: crawl.robots.present ? "Found robots.txt." : "Publish robots.txt with clear crawler rules.",
    },
    {
      id: "sitemap",
      label: "Sitemap",
      passed: discovery.report.sitemapUrls.length > 0,
      weight: 7,
      detail:
        discovery.report.sitemapUrls.length > 0
          ? `Found ${discovery.report.sitemapUrls.length} sitemap URLs.`
          : "Publish sitemap.xml and reference it from robots.txt.",
    },
    {
      id: "schema_org",
      label: "Schema.org structured data",
      passed: home.schemaTypes.length > 0,
      weight: 8,
      detail:
        home.schemaTypes.length > 0 ? `Found JSON-LD types: ${home.schemaTypes.join(", ")}.` : "Add Schema.org JSON-LD structured data.",
    },
    {
      id: "title_meta",
      label: "Title and meta description",
      passed: Boolean(home.title && home.description),
      weight: 9,
      detail: home.title && home.description ? "Found page title and meta description." : "Add a descriptive <title> and meta description.",
    },
    {
      id: "canonical",
      label: "Canonical URL",
      passed: Boolean(home.canonicalUrl),
      weight: 3,
      detail: home.canonicalUrl ? "Found canonical URL." : 'Add <link rel="canonical">.',
    },
    {
      id: "extractable_text",
      label: "Extractable content",
      passed: Boolean(home.text.trim() && home.headings.length > 0),
      weight: 5,
      detail:
        home.text.trim() && home.headings.length > 0
          ? `Extracted ${home.headings.length} headings and ${home.text.length} characters of text.`
          : "Serve meaningful server-rendered headings and text.",
    },
  ];
  const maxScore = checks.reduce((total, check) => total + check.weight, 0);
  const score = checks.reduce((total, check) => total + (check.passed ? check.weight : 0), 0);
  return { url: home.url, score, maxScore, checks };
}
