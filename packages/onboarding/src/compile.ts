import {
  buildAgentBundle,
  buildQuoteCapabilities,
  crawlSite,
  DEFAULT_MAX_OFFERS,
  discoverSite,
  extractOffers,
  extractPage,
  mergeSiteOffers,
  readableText,
  safeFetchHtml,
  toId,
  type AgentBundle,
  type CapabilityDefinition,
  type CrawlResult,
  type ExtractedPage,
  type FetchLike,
  type JsonSchema,
  type Offer,
  type PageSnapshot,
  type SafeFetchOptions,
  type SiteDiscoveryReport,
} from "@xvois/compiler";
import { buildApiReadUrl } from "@xvois/runtime";
import type { DnsResolver } from "@xvois/shared";
import { buildOawArtifacts, validateOawArtifacts, type ArtifactCheck } from "@xvois/protocol-adapters";
import {
  publishGate,
  validateCapability,
  verifyCapability,
  type GateResult,
  type OfferApprovalEntry,
  type PageApprovalEntry,
  type SitePage,
} from "@xvois/trust";
import { applyOfferApprovals, keepPageApprovals, type AppliedApprovals } from "./offer-approval.js";

export { applyOfferApprovals } from "./offer-approval.js";

export interface CompileOptions {
  maxPages?: number;
  maxDepth?: number;
  allowLoopback?: boolean;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
  resolver?: DnsResolver;
  respectRobots?: boolean;
  /** Preferred OpenAPI operationId to publish as the single public api_read capability. */
  apiOperationId?: string;
  /** Lifetime of an extracted offer in seconds. Default 86400. */
  offerTtlSeconds?: number;
  /** Maximum offers kept per site. Default 500. */
  maxOffers?: number;
  /** Owner approvals from an earlier compile. Only those that still match the page are kept. */
  offerApprovals?: readonly OfferApprovalEntry[];
  /** The same for pages. */
  pageApprovals?: readonly PageApprovalEntry[];
  /** Fixed timestamp for deterministic builds and tests. */
  now?: string;
}

export interface CompiledSite {
  crawl: CrawlResult;
  pages: ExtractedPage[];
  discovery: SiteDiscoveryReport;
  skippedDiscoveries: Array<{ reason: string; url: string }>;
  capabilities: CapabilityDefinition[];
  gates: Record<string, GateResult>;
  /** Extracted offers, highest confidence first, then sorted by id. */
  offers: Offer[];
  /** Earlier owner approvals that no longer match an offer on the site. */
  droppedApprovals: AppliedApprovals["dropped"];
  /** Earlier page approvals whose page changed or disappeared. */
  droppedPageApprovals: Array<{ url: string; reasons: string[] }>;
  bundle: AgentBundle;
  artifacts: Record<string, string>;
  artifactCheck: ArtifactCheck;
}

/** Only one public API operation is published per site in this P0 slice. */
const MAX_PUBLISHED_API_CAPABILITIES = 1;

function sampleQueryArguments(schema: JsonSchema): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  for (const name of schema.required ?? []) {
    const property = schema.properties?.[name];
    if (!property) continue;
    const type = typeof property.type === "string" ? property.type : "string";
    if (type === "integer" || type === "number") {
      if (typeof property.minimum === "number") args[name] = property.minimum;
      else if (typeof property.default === "number") args[name] = property.default;
      else if (Array.isArray(property.enum) && typeof property.enum[0] === "number") args[name] = property.enum[0];
      else args[name] = 1;
    } else if (type === "boolean") {
      args[name] = false;
    } else if (Array.isArray(property.enum) && typeof property.enum[0] === "string") {
      args[name] = property.enum[0];
    } else if (typeof property.default === "string") {
      args[name] = property.default;
    } else {
      args[name] = "sample";
    }
  }
  return args;
}

function apiSelectionScore(capability: CapabilityDefinition): number {
  const text = `${capability.id} ${capability.invocation.kind === "api_read" ? capability.invocation.url : ""}`.toLowerCase();
  const looksOperational =
    /\/(health|ready|healthz|readyz|live|ping|status)(?:$|[?#/])/.test(text) || /\b(health|ready|liveness|readiness|ping)\b/.test(text);
  let score = looksOperational ? -100 : 10;
  score += Object.keys(capability.inputSchema.properties ?? {}).length * 5;
  return score;
}

function compareApiCapabilities(a: CapabilityDefinition, b: CapabilityDefinition, preferredOperationId?: string): number {
  if (preferredOperationId) {
    const preferredId = `api_${toId(preferredOperationId)}`;
    if (a.id === preferredId && b.id !== preferredId) return -1;
    if (b.id === preferredId && a.id !== preferredId) return 1;
  }
  const scoreDifference = apiSelectionScore(b) - apiSelectionScore(a);
  if (scoreDifference !== 0) return scoreDifference;
  return a.id.localeCompare(b.id);
}

async function testCapability(capability: CapabilityDefinition, pages: ExtractedPage[], fetchOptions: SafeFetchOptions = {}) {
  const validation = validateCapability(capability);
  if (!validation.ok) return { passed: false, note: "Capability failed schema validation." };

  const invocation = capability.invocation;
  if (invocation.kind === "read_page") {
    const pageUrl = invocation.pageUrl;
    const page = pages.find((item) => item.url === pageUrl);
    if (!page) return { passed: false, note: "Target page was not fetched during the crawl.", url: pageUrl };
    if (!page.text) return { passed: false, note: "Target page has no readable text.", url: page.url };
    return { passed: true, note: `Read page "${page.title || page.url}" with ${page.text.length} characters of text.`, url: page.url };
  }

  if (invocation.kind === "navigate") {
    const pageUrl = invocation.pageUrl;
    const enumPaths = capability.inputSchema.properties?.path?.enum ?? [];
    if (enumPaths.length === 0) return { passed: false, note: "No navigable paths were discovered.", url: pageUrl };
    return { passed: true, note: `Navigation target list has ${enumPaths.length} observed paths.`, url: pageUrl };
  }

  if (invocation.kind === "api_read") {
    if (capability.execution.params?.access !== "public") {
      return { passed: false, note: "OpenAPI operation is not declared public. Capability stays held back.", url: invocation.url };
    }
    const probeUrl = buildApiReadUrl(invocation.url, capability.inputSchema, sampleQueryArguments(capability.inputSchema));
    try {
      const response = await safeFetchHtml(probeUrl, {
        ...fetchOptions,
        allowedContentTypes: ["application/json", "text/plain"],
        maxBytes: 200_000,
        maxRedirects: 2,
      });
      if (!response.body.trim()) {
        return { passed: false, note: `GET ${probeUrl} returned an empty body.`, url: invocation.url };
      }
      return {
        passed: true,
        note: `GET ${response.url} returned HTTP ${response.status} (${response.contentType}) with ${response.body.length} characters.`,
        url: invocation.url,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown error";
      return { passed: false, note: `API probe failed: ${message}`, url: invocation.url };
    }
  }
  if (invocation.kind === "a2a_skill") {
    return { passed: false, note: "A2A execution adapter is not verified yet. Capability stays held back.", url: invocation.agentCardUrl };
  }
  return { passed: false, note: "Site action needs an owner-confirmed handler before it can be tested." };
}

/** What an agent can say about a site: its page texts and its prices, as they were read at `now`. */
export function readContent(
  snapshots: readonly PageSnapshot[],
  options: { now: string; offerTtlSeconds?: number; maxOffers?: number },
): { pages: SitePage[]; offers: Offer[] } {
  const { now } = options;
  const pages = snapshots
    .map((snapshot) => ({
      url: snapshot.url,
      title: extractPage(snapshot.html, snapshot.url).title,
      text: readableText(snapshot.html),
      observedAt: now,
    }))
    .filter((page, index, all) => page.text !== "" && all.findIndex((other) => other.url === page.url) === index);
  const offers = mergeSiteOffers(
    snapshots.map((snapshot) => ({ url: snapshot.url, ...extractOffers(snapshot.html, snapshot.url, options) })),
    { maxOffers: Math.max(1, Math.min(5000, Math.floor(options.maxOffers ?? DEFAULT_MAX_OFFERS))) },
  );
  return { pages, offers };
}

/** Vertical slice: URL -> robots + discovery adapters -> crawl -> content -> Capability IR -> verification -> artifacts. */
export async function compileSite(url: string, options: CompileOptions = {}): Promise<CompiledSite> {
  const now = options.now ?? new Date().toISOString();
  const crawl = await crawlSite(url, {
    maxPages: options.maxPages ?? 5,
    maxDepth: options.maxDepth ?? 2,
    allowLoopback: options.allowLoopback ?? false,
    timeoutMs: options.timeoutMs,
    fetchImpl: options.fetchImpl,
    resolver: options.resolver,
    respectRobots: options.respectRobots,
  });

  const pages = crawl.snapshots.map((snapshot) => extractPage(snapshot.html, snapshot.url));
  const home = pages[0];
  if (!home) throw new Error("Crawl returned no pages.");

  const discovery = await discoverSite({
    startUrl: home.url,
    pages,
    options: {
      robots: crawl.robots,
      now,
      fetch: {
        fetchImpl: options.fetchImpl,
        resolver: options.resolver,
        allowLoopback: options.allowLoopback ?? false,
        timeoutMs: options.timeoutMs,
      },
    },
  });

  const fetchOptions: SafeFetchOptions = {
    fetchImpl: options.fetchImpl,
    resolver: options.resolver,
    allowLoopback: options.allowLoopback ?? false,
    timeoutMs: options.timeoutMs,
  };
  let publishedApiCount = 0;
  const preferredApiId = options.apiOperationId ? `api_${toId(options.apiOperationId)}` : undefined;
  const tester = async (capability: CapabilityDefinition) => {
    if (capability.invocation.kind !== "api_read") return testCapability(capability, pages, fetchOptions);
    if (preferredApiId && capability.id !== preferredApiId) {
      return {
        passed: false,
        note: `Only the requested API operation "${options.apiOperationId}" may be published. Capability stays held back.`,
        url: capability.invocation.url,
      };
    }
    if (publishedApiCount >= MAX_PUBLISHED_API_CAPABILITIES) {
      return {
        passed: false,
        note: "Only one public API operation is published per site in this P0 slice. Capability stays held back.",
        url: capability.invocation.url,
      };
    }
    const check = await testCapability(capability, pages, fetchOptions);
    if (check.passed) publishedApiCount += 1;
    return check;
  };

  const verified: CapabilityDefinition[] = [];
  const nonApiOrdered = discovery.capabilities
    .filter((capability) => capability.invocation.kind !== "api_read")
    .sort((a, b) => a.id.localeCompare(b.id));
  const apiOrdered = discovery.capabilities
    .filter((capability) => capability.invocation.kind === "api_read")
    .sort((a, b) => compareApiCapabilities(a, b, options.apiOperationId));
  for (const candidate of [...nonApiOrdered, ...apiOrdered]) {
    const outcome = await verifyCapability(candidate, tester, now);
    verified.push(outcome.capability);
  }

  const gates: Record<string, GateResult> = {};
  for (const capability of verified) {
    gates[capability.id] = publishGate(capability);
  }

  const content = readContent(crawl.snapshots, {
    now,
    ...(options.offerTtlSeconds !== undefined ? { offerTtlSeconds: options.offerTtlSeconds } : {}),
    ...(options.maxOffers !== undefined ? { maxOffers: options.maxOffers } : {}),
  });

  const applied = await applyOfferApprovals(content.offers, options.offerApprovals ?? [], { siteUrl: home.url, now });
  const { offers } = applied;
  const approvedQuotes = new Map(applied.approved.map(({ capability }) => [capability.id, capability]));
  for (const { capability, gate } of applied.approved) gates[capability.id] = gate;
  const quoteCapabilities = buildQuoteCapabilities(offers).map((capability) => approvedQuotes.get(capability.id) ?? capability);
  const bundle = buildAgentBundle({
    site: { url: home.url, title: home.title || new URL(home.url).hostname },
    capabilities: [...verified, ...quoteCapabilities],
    publishable: (capability) => gates[capability.id]?.ok === true,
    offers,
    generatedAt: now,
  });

  const { files } = buildOawArtifacts(bundle, { discovery: discovery.report });
  if (options.offerApprovals) files["offer-approvals.json"] = JSON.stringify(applied.approvals, null, 2);
  files["pages.json"] = JSON.stringify(content.pages, null, 2);
  const pageApprovals = keepPageApprovals(content.pages, options.pageApprovals ?? [], { siteUrl: home.url, now });
  if (options.pageApprovals) files["page-approvals.json"] = JSON.stringify(pageApprovals.kept, null, 2);
  const artifactCheck = validateOawArtifacts(files);

  return {
    crawl,
    pages,
    discovery: discovery.report,
    skippedDiscoveries: discovery.skipped,
    capabilities: verified,
    gates,
    offers,
    droppedApprovals: applied.dropped,
    droppedPageApprovals: pageApprovals.dropped,
    bundle,
    artifacts: files,
    artifactCheck,
  };
}
