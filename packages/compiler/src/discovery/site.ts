import { parse as parseYaml } from "yaml";
import { XvoisError } from "@xvois/shared";
import type { CapabilityDefinition, EvidenceReference, JsonSchema } from "../capability-ir/schema.js";
import { capabilitySchema } from "../capability-ir/schema.js";
import type { ExtractedPage } from "../content/extract.js";
import { readAgentCard } from "./agent-card.js";
import { safeFetchHtml, type SafeFetchOptions } from "../ingestion/fetch.js";
import { parseSitemapUrls } from "../ingestion/sitemap.js";
import { discoverCapabilities, makeCapability, TEXT_OUTPUT, toId, type CandidateInput, type DiscoveryResult } from "./discover.js";

export type AdapterName =
  "xvois-manifest" | "well-known.agent-card" | "well-known.api-catalog" | "well-known.ai" | "sitemap" | "schema-org" | "openapi" | "html";

export interface AdapterProbe {
  adapter: AdapterName;
  url: string;
  status: "ok" | "not_found" | "failed" | "skipped";
  detail: string;
  findings: string[];
}

export interface SiteDiscoveryReport {
  startUrl: string;
  generatedAt: string;
  robots: { present: boolean; disallowed: string[]; sitemaps: string[] };
  canonicalUrl?: string;
  schemaTypes: string[];
  sitemapUrls: string[];
  adapters: AdapterProbe[];
}

export interface SiteDiscoveryResult {
  capabilities: CapabilityDefinition[];
  skipped: Array<{ reason: string; url: string }>;
  report: SiteDiscoveryReport;
}

export interface SiteDiscoveryOptions {
  robots?: { present: boolean; disallowed: string[]; sitemaps: string[] };
  fetch?: SafeFetchOptions;
  now?: string;
  maxSitemapUrls?: number;
}

interface ProbeResult {
  ok: boolean;
  status: AdapterProbe["status"];
  body?: string;
  detail: string;
}

const JSON_TYPES = ["application/json", "application/ld+json", "application/linkset+json", "application/openapi+json"];
const YAML_TYPES = ["application/yaml", "text/yaml", "application/x-yaml", "text/x-yaml"];

async function probe(
  url: string,
  fetchOptions: SafeFetchOptions,
  allowedContentTypes: string[],
  maxBytes = 1_000_000,
): Promise<ProbeResult> {
  try {
    const page = await safeFetchHtml(url, { ...fetchOptions, allowedContentTypes, maxBytes, maxRedirects: 2 });
    return { ok: true, status: "ok", body: page.body, detail: `HTTP ${page.status} (${page.contentType})` };
  } catch (error) {
    if (error instanceof XvoisError) {
      const httpStatus = typeof error.details.status === "number" ? ` ${error.details.status}` : "";
      const notFound = error.code === "FETCH_FAILED" && error.details.status === 404;
      return { ok: false, status: notFound ? "not_found" : "failed", detail: `${error.code}${httpStatus}` };
    }
    return { ok: false, status: "failed", detail: "FETCH_FAILED" };
  }
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return undefined;
  }
}

function parseDocument(body: string): unknown {
  const json = parseJson(body);
  if (json !== undefined) return json;
  try {
    return parseYaml(body, { maxAliasCount: 20 }) as unknown;
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sameOrigin(url: string, origin: string): boolean {
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
}

function adapterCapability(idBase: string, input: Omit<CandidateInput, "id">, now: string): CapabilityDefinition {
  return makeCapability({ ...input, id: toId(idBase) }, now);
}

function sourceEvidence(adapter: string, url: string, note: string, now: string): EvidenceReference {
  return { type: "source", url, locator: adapter, note, observedAt: now };
}

/** Native XVOIS bundle published by a site: /capabilities.json. */
async function discoverXvoisManifest(
  origin: string,
  fetchOptions: SafeFetchOptions,
  capabilities: CapabilityDefinition[],
  adapters: AdapterProbe[],
): Promise<void> {
  const url = `${origin}/capabilities.json`;
  const probeResult = await probe(url, fetchOptions, JSON_TYPES);
  if (!probeResult.ok || !probeResult.body) {
    adapters.push({ adapter: "xvois-manifest", url, status: probeResult.status, detail: probeResult.detail, findings: [] });
    return;
  }
  const parsed = parseJson(probeResult.body);
  if (!isRecord(parsed) || !Array.isArray(parsed.published)) {
    adapters.push({ adapter: "xvois-manifest", url, status: "failed", detail: "Not a XVOIS capabilities.json file.", findings: [] });
    return;
  }
  const findings: string[] = [];
  for (const candidate of parsed.published) {
    const result = capabilitySchema.safeParse(candidate);
    if (!result.success) continue;
    const capability = result.data;
    if (capabilities.some((item) => item.id === capability.id)) continue;
    capabilities.push({ ...capability, source: { adapter: "xvois-manifest", url, note: "Published by the site's own XVOIS bundle." } });
    findings.push(capability.id);
  }
  adapters.push({
    adapter: "xvois-manifest",
    url,
    status: "ok",
    detail: `Found ${findings.length} valid published capabilities in ${parsed.published.length} entries.`,
    findings,
  });
}

/** A2A Agent Card, 1.0 or 0.3: /.well-known/agent-card.json (fallback agent.json). */
async function discoverAgentCard(
  origin: string,
  fetchOptions: SafeFetchOptions,
  now: string,
  capabilities: CapabilityDefinition[],
  adapters: AdapterProbe[],
): Promise<void> {
  const candidates = [`${origin}/.well-known/agent-card.json`, `${origin}/.well-known/agent.json`];
  for (const url of candidates) {
    const probeResult = await probe(url, fetchOptions, JSON_TYPES);
    if (!probeResult.ok || !probeResult.body) {
      adapters.push({ adapter: "well-known.agent-card", url, status: probeResult.status, detail: probeResult.detail, findings: [] });
      continue;
    }
    const card = readAgentCard(parseJson(probeResult.body), url);
    if (!card) {
      adapters.push({ adapter: "well-known.agent-card", url, status: "failed", detail: "Not a valid A2A Agent Card.", findings: [] });
      continue;
    }
    const remote = {
      agentCardUrl: url,
      protocolVersion: card.protocolVersion,
      ...(card.endpointUrl ? { endpointUrl: card.endpointUrl } : {}),
    };
    const findings: string[] = [];
    for (const rawSkill of card.skills.slice(0, 20)) {
      if (!isRecord(rawSkill) || typeof rawSkill.id !== "string" || !rawSkill.id) continue;
      const skillId = rawSkill.id;
      const name = typeof rawSkill.name === "string" && rawSkill.name ? rawSkill.name : skillId;
      const description =
        typeof rawSkill.description === "string" && rawSkill.description
          ? rawSkill.description
          : `Delegate the A2A skill "${name}" to the remote agent.`;
      const capability = adapterCapability(
        `a2a_${skillId}`,
        {
          name: `Remote agent skill: ${name}`,
          description,
          inputSchema: {
            type: "object",
            properties: { request: { type: "string", description: "Request text for the remote agent skill." } },
            required: ["request"],
          },
          outputSchema: TEXT_OUTPUT,
          invocation: { kind: "a2a_skill", agentCardUrl: url, skillId },
          preconditions: ["A compatible A2A runtime must be connected."],
          permissions: [{ scope: "agent:delegate", reason: "Sends a request to another agent.", requiresApproval: true }],
          riskLevel: "medium",
          evidence: [sourceEvidence("well-known.agent-card", url, `Agent Card "${card.name}" advertises skill "${name}".`, now)],
          source: { adapter: "well-known.agent-card", url, note: `A2A Agent Card skill "${skillId}".` },
          confidence: 0.9,
          execution: { adapter: "a2a-client", params: { ...remote, skillId } },
          verification: {
            strategy: "manual_review",
            description: "A2A execution is not wired to a runtime yet. The capability stays unverified.",
          },
        },
        now,
      );
      if (capabilities.some((item) => item.id === capability.id)) continue;
      capabilities.push(capability);
      findings.push(capability.id);
    }
    adapters.push({
      adapter: "well-known.agent-card",
      url,
      status: "ok",
      detail: `Agent Card "${card.name}" (A2A ${card.protocolVersion}) with ${findings.length} mapped skills.${
        card.sameOrigin === false ? " Its endpoint is on another origin." : ""
      }`,
      findings,
    });
    return;
  }
}

function resolveSameOrigin(raw: string, base: string, origin: string): string | undefined {
  try {
    const resolved = new URL(raw, base).toString();
    return sameOrigin(resolved, origin) ? resolved : undefined;
  } catch {
    return undefined;
  }
}

function parseApiCatalog(body: string, origin: string): string[] | undefined {
  const parsed = parseJson(body);
  if (!isRecord(parsed) || !Array.isArray(parsed.linkset)) return undefined;
  const serviceDescs: string[] = [];
  for (const entry of parsed.linkset) {
    if (!isRecord(entry) || !Array.isArray(entry["service-desc"])) continue;
    const anchor = typeof entry.anchor === "string" ? entry.anchor : origin;
    for (const link of entry["service-desc"]) {
      const href = typeof link === "string" ? link : isRecord(link) && typeof link.href === "string" ? link.href : undefined;
      const resolved = href ? resolveSameOrigin(href, anchor, origin) : undefined;
      if (resolved && !serviceDescs.includes(resolved)) serviceDescs.push(resolved);
    }
  }
  return serviceDescs;
}

/** RFC 9727 API Catalog: /.well-known/api-catalog. */
async function discoverApiCatalog(origin: string, fetchOptions: SafeFetchOptions, adapters: AdapterProbe[]): Promise<string[]> {
  const url = `${origin}/.well-known/api-catalog`;
  const probeResult = await probe(url, fetchOptions, JSON_TYPES);
  if (!probeResult.ok || !probeResult.body) {
    adapters.push({ adapter: "well-known.api-catalog", url, status: probeResult.status, detail: probeResult.detail, findings: [] });
    return [];
  }
  const serviceDescs = parseApiCatalog(probeResult.body, origin);
  if (!serviceDescs) {
    adapters.push({
      adapter: "well-known.api-catalog",
      url,
      status: "failed",
      detail: "Not a valid RFC 9727 linkset document.",
      findings: [],
    });
    return [];
  }
  adapters.push({
    adapter: "well-known.api-catalog",
    url,
    status: "ok",
    detail: `Found ${serviceDescs.length} same-origin service-desc links.`,
    findings: serviceDescs,
  });
  return serviceDescs;
}

/** Experimental adapter for /.well-known/ai (Internet-Draft). It records presence only. */
async function discoverWellKnownAi(origin: string, fetchOptions: SafeFetchOptions, adapters: AdapterProbe[]): Promise<void> {
  const url = `${origin}/.well-known/ai`;
  const probeResult = await probe(url, fetchOptions, JSON_TYPES);
  if (!probeResult.ok || !probeResult.body) {
    adapters.push({
      adapter: "well-known.ai",
      url,
      status: probeResult.status,
      detail: `${probeResult.detail} (experimental)`,
      findings: [],
    });
    return;
  }
  const parsed = parseJson(probeResult.body);
  if (!isRecord(parsed)) {
    adapters.push({ adapter: "well-known.ai", url, status: "failed", detail: "Not a JSON document (experimental).", findings: [] });
    return;
  }
  const keys = Object.keys(parsed).slice(0, 20);
  adapters.push({
    adapter: "well-known.ai",
    url,
    status: "ok",
    detail: "Experimental Internet-Draft endpoint found. Not mapped to executable capabilities.",
    findings: keys,
  });
}

/** Sitemap discovery from robots.txt Sitemap lines or /sitemap.xml. */
async function discoverSitemap(
  origin: string,
  fetchOptions: SafeFetchOptions,
  robots: SiteDiscoveryOptions["robots"],
  maxUrls: number,
  adapters: AdapterProbe[],
): Promise<string[]> {
  const candidates: string[] = [];
  for (const raw of robots?.sitemaps ?? []) {
    const resolved = resolveSameOrigin(raw, origin, origin);
    if (resolved && !candidates.includes(resolved)) candidates.push(resolved);
  }
  const fallback = `${origin}/sitemap.xml`;
  if (!candidates.includes(fallback)) candidates.push(fallback);

  const urls: string[] = [];
  for (const url of candidates.slice(0, 3)) {
    const probeResult = await probe(url, fetchOptions, ["application/xml", "text/xml"], 500_000);
    if (!probeResult.ok || !probeResult.body) {
      adapters.push({ adapter: "sitemap", url, status: probeResult.status, detail: probeResult.detail, findings: [] });
      continue;
    }
    const found = parseSitemapUrls(probeResult.body, origin, maxUrls);
    const fresh = found.filter((item) => !urls.includes(item));
    urls.push(...fresh);
    adapters.push({
      adapter: "sitemap",
      url,
      status: "ok",
      detail: `Found ${fresh.length} same-origin page URLs.`,
      findings: fresh.slice(0, 20),
    });
  }
  return urls.slice(0, maxUrls);
}

function isPublicOpenApiOperation(operation: Record<string, unknown>): boolean {
  const declaredSecurity = Array.isArray(operation.security) ? operation.security : undefined;
  if (declaredSecurity !== undefined) return declaredSecurity.length === 0;
  const xAccess = typeof operation["x-access"] === "string" ? operation["x-access"].trim().toLowerCase() : "";
  return /^public(?:$|[;,\s])/.test(xAccess);
}

function buildOpenApiQuerySchema(operation: Record<string, unknown>, pathItem: Record<string, unknown>): JsonSchema {
  const properties: Record<string, JsonSchema> = {};
  const required: string[] = [];
  const mergedParameters = new Map<string, Record<string, unknown>>();
  const pathParameters = Array.isArray(pathItem.parameters) ? pathItem.parameters : [];
  const operationParameters = Array.isArray(operation.parameters) ? operation.parameters : [];
  for (const rawParameter of [...pathParameters, ...operationParameters]) {
    if (!isRecord(rawParameter) || rawParameter.in !== "query" || typeof rawParameter.name !== "string") continue;
    mergedParameters.set(rawParameter.name, rawParameter);
  }
  for (const rawParameter of [...mergedParameters.values()].slice(0, 12)) {
    const name = rawParameter.name as string;
    const schema = isRecord(rawParameter.schema) ? rawParameter.schema : {};
    const property: JsonSchema = {
      type: typeof schema.type === "string" ? schema.type : "string",
      description: typeof rawParameter.description === "string" ? rawParameter.description : `Query parameter ${name}.`,
    };
    if (Array.isArray(schema.enum)) property.enum = schema.enum;
    for (const constraint of [
      "minimum",
      "maximum",
      "exclusiveMinimum",
      "exclusiveMaximum",
      "minLength",
      "maxLength",
      "pattern",
      "format",
      "default",
      "example",
    ]) {
      if (schema[constraint] !== undefined) property[constraint] = schema[constraint];
    }
    properties[name] = property;
    if (rawParameter.required === true) required.push(name);
  }
  return { type: "object", properties, required, additionalProperties: false };
}

function buildOpenApiOutputSchema(operation: Record<string, unknown>): JsonSchema {
  const responses = isRecord(operation.responses) ? operation.responses : {};
  const successKey = Object.keys(responses)
    .filter((key) => /^2(?:\d\d|XX)$/i.test(key))
    .sort()[0];
  const response = successKey ? responses[successKey] : undefined;
  if (isRecord(response) && isRecord(response.content)) {
    const media = isRecord(response.content["application/json"]) ? response.content["application/json"] : undefined;
    if (media && isRecord(media.schema)) {
      return { ...(media.schema as unknown as JsonSchema) };
    }
  }
  return { type: "object", description: "JSON response from the documented API operation." };
}

function openApiCapabilities(doc: unknown, docUrl: string, origin: string, now: string): CapabilityDefinition[] {
  if (!isRecord(doc) || !isRecord(doc.paths)) return [];
  const servers = Array.isArray(doc.servers) ? doc.servers : [];
  const firstServer = servers[0];
  let base = origin;
  if (isRecord(firstServer) && typeof firstServer.url === "string") {
    try {
      base = new URL(firstServer.url, docUrl).toString();
    } catch {
      base = origin;
    }
  }
  const capabilities: CapabilityDefinition[] = [];
  for (const [path, rawPathItem] of Object.entries(doc.paths)) {
    if (!isRecord(rawPathItem)) continue;
    const operation = rawPathItem.get;
    if (!isRecord(operation)) continue;
    if (path.includes("{")) continue;
    let targetUrl: string;
    try {
      targetUrl = new URL(path, base).toString();
    } catch {
      continue;
    }
    const operationId = typeof operation.operationId === "string" ? operation.operationId : `get_${path}`;
    const access = isPublicOpenApiOperation(operation) ? "public" : "restricted";
    const summary = typeof operation.summary === "string" && operation.summary ? operation.summary : `GET ${path}`;
    const description =
      typeof operation.description === "string" && operation.description
        ? operation.description
        : `${summary} from the site OpenAPI description.`;
    const inputSchema = buildOpenApiQuerySchema(operation, rawPathItem);
    const outputSchema = buildOpenApiOutputSchema(operation);

    capabilities.push(
      adapterCapability(
        `api_${operationId}`,
        {
          name: summary,
          description,
          inputSchema,
          outputSchema,
          invocation: { kind: "api_read", url: targetUrl, method: "GET" },
          preconditions: ["The API endpoint is public and reachable."],
          permissions: [{ scope: "site:read", reason: "Reads public data from the documented API.", requiresApproval: false }],
          riskLevel: "low",
          evidence: [sourceEvidence("openapi", docUrl, `OpenAPI operation ${operationId} at GET ${path}.`, now)],
          source: { adapter: "openapi", url: docUrl, note: `OpenAPI path ${path}.` },
          confidence: 0.8,
          execution: { adapter: "http-get", params: { url: targetUrl, method: "GET", access } },
          verification: { strategy: "api_probe", description: "Check that GET returns a 2xx response and a body." },
        },
        now,
      ),
    );
  }
  return capabilities;
}

/** OpenAPI discovery from RFC 9727 links, HTML service-desc links, or /openapi.json. */
async function discoverOpenApi(
  origin: string,
  pages: ExtractedPage[],
  fetchOptions: SafeFetchOptions,
  now: string,
  catalogLinks: string[],
  capabilities: CapabilityDefinition[],
  adapters: AdapterProbe[],
): Promise<void> {
  const candidates: string[] = [...catalogLinks];
  for (const page of pages) {
    for (const url of page.serviceDescUrls) {
      if (sameOrigin(url, origin) && !candidates.includes(url)) candidates.push(url);
    }
  }
  const fallback = `${origin}/openapi.json`;
  if (candidates.length === 0) candidates.push(fallback);

  for (const url of candidates.slice(0, 5)) {
    const probeResult = await probe(url, fetchOptions, [...JSON_TYPES, ...YAML_TYPES]);
    if (!probeResult.ok || !probeResult.body) {
      adapters.push({ adapter: "openapi", url, status: probeResult.status, detail: probeResult.detail, findings: [] });
      continue;
    }
    const doc = parseDocument(probeResult.body);
    const found = openApiCapabilities(doc, url, origin, now);
    if (!isRecord(doc) || !isRecord(doc.paths)) {
      adapters.push({ adapter: "openapi", url, status: "failed", detail: "Not an OpenAPI document with paths.", findings: [] });
      continue;
    }
    const fresh = found.filter((capability) => !capabilities.some((item) => item.id === capability.id));
    capabilities.push(...fresh);
    adapters.push({
      adapter: "openapi",
      url,
      status: "ok",
      detail: `Found ${fresh.length} GET operations.`,
      findings: fresh.map((item) => item.id),
    });
  }
}

function schemaOrgProbe(pages: ExtractedPage[], adapters: AdapterProbe[], startUrl: string): string[] {
  const types = new Set<string>();
  for (const page of pages) for (const type of page.schemaTypes) types.add(type);
  const sorted = [...types].sort();
  adapters.push({
    adapter: "schema-org",
    url: startUrl,
    status: sorted.length > 0 ? "ok" : "skipped",
    detail: sorted.length > 0 ? `Found JSON-LD types: ${sorted.join(", ")}.` : "No JSON-LD structured data found.",
    findings: sorted,
  });
  return sorted;
}

/**
 * Universal website discovery. Runs optional adapters in roadmap order:
 * native XVOIS manifest -> .well-known (A2A, API catalog, ai) -> sitemap -> Schema.org
 * -> HTML/form/link analyzer -> OpenAPI from declared service descriptions.
 * An adapter failure never stops the other adapters.
 */
export async function discoverSite(input: {
  startUrl: string;
  pages: ExtractedPage[];
  options?: SiteDiscoveryOptions;
}): Promise<SiteDiscoveryResult> {
  const { startUrl, pages } = input;
  const options = input.options ?? {};
  const now = options.now ?? new Date().toISOString();
  const fetchOptions = options.fetch ?? {};
  const origin = new URL(startUrl).origin;
  const capabilities: CapabilityDefinition[] = [];
  const adapters: AdapterProbe[] = [];

  await discoverXvoisManifest(origin, fetchOptions, capabilities, adapters);
  await discoverAgentCard(origin, fetchOptions, now, capabilities, adapters);
  const catalogLinks = await discoverApiCatalog(origin, fetchOptions, adapters);
  await discoverWellKnownAi(origin, fetchOptions, adapters);
  const sitemapUrls = await discoverSitemap(origin, fetchOptions, options.robots, options.maxSitemapUrls ?? 200, adapters);
  const schemaTypes = schemaOrgProbe(pages, adapters, startUrl);
  await discoverOpenApi(origin, pages, fetchOptions, now, catalogLinks, capabilities, adapters);

  const html: DiscoveryResult = discoverCapabilities(pages, now);
  const freshHtml = html.capabilities.filter((capability) => !capabilities.some((item) => item.id === capability.id));
  capabilities.push(...freshHtml);
  adapters.push({
    adapter: "html",
    url: startUrl,
    status: "ok",
    detail: `HTML analyzer found ${freshHtml.length} capabilities.`,
    findings: freshHtml.map((item) => item.id),
  });

  const canonicalUrl = pages.find((page) => page.canonicalUrl)?.canonicalUrl;
  const report: SiteDiscoveryReport = {
    startUrl,
    generatedAt: now,
    robots: options.robots ?? { present: false, disallowed: [], sitemaps: [] },
    ...(canonicalUrl ? { canonicalUrl } : {}),
    schemaTypes,
    sitemapUrls,
    adapters,
  };

  return { capabilities, skipped: html.skipped, report };
}
