import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readdir, readFile } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { createProviderFromEnv, type AiProvider } from "@xvois/ai";
import {
  extractPage,
  OFFERS_SCHEMA_VERSION,
  safeFetchHtml,
  type AgentBundle,
  type CapabilityDefinition,
  type JsonSchema,
  type Offer,
} from "@xvois/compiler";
import {
  A2A_CARD_PATH,
  A2A_ENDPOINT_PATH,
  buildA2aAgentCard,
  createSkillActions,
  handleA2aRequest,
  type A2aActionSet,
} from "@xvois/protocol-adapters";
import {
  buildApiReadUrl,
  invokeCapability,
  loadBundleDirectory,
  normalizeApiQueryArguments,
  type ApiLoader,
  type LoadedBundle,
  type PageLoader,
} from "@xvois/runtime";
import { redactText } from "@xvois/shared";
import { readBrowserAsset, readBrowserFonts } from "./assets.js";
import {
  closeServer,
  createRequestId,
  defaultRequestLog,
  FixedWindowRateLimiter,
  isAllowedOrigin,
  isAuthorizedRequest,
  isLoopbackBindHost,
  listenOnHost,
  readTextBody,
  sendEmpty,
  sendError,
  sendJson,
  sendText,
  type RateLimitOptions,
  type RequestLogEntry,
} from "./http.js";

export interface A2aServeOptions {
  grantedScopes?: string[];
  userConfirmed?: boolean;
  provider?: AiProvider;
}

export interface ServeOptions {
  port?: number;
  host?: string;
  allowedOrigins?: string[];
  authToken?: string;
  allowLoopback?: boolean;
  timeoutMs?: number;
  rateLimit?: RateLimitOptions | false;
  log?: (entry: RequestLogEntry) => void;
  requestTimeoutMs?: number;
  /** Local A2A JSON-RPC endpoint options. Pass false to disable it. */
  a2a?: A2aServeOptions | false;
}

export interface RuntimeServer {
  server: Server;
  url: string;
  port: number;
  bundle: LoadedBundle;
  close(): Promise<void>;
}

interface RuntimeRequestContext {
  files: Map<string, string>;
  allowedPages: Set<string>;
  allowedApis: AllowedApi[];
  options: ServeOptions;
  bundle: LoadedBundle;
  runtimeHtml: string;
  runtimeJs: string;
  fonts: Map<string, Buffer>;
  rateLimiter: FixedWindowRateLimiter | null;
  a2a: { actions: A2aActionSet; bundle: AgentBundle } | null;
}

const PUBLIC_BUNDLE_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "*",
};

const PUBLIC_AGENT_FILE_HEADERS = {
  ...PUBLIC_BUNDLE_HEADERS,
  "cache-control": "no-store",
};

/** Public OAW files served at the site root: manifest, links, and network definitions. */
function publicAgentFileKey(pathname: string): string | undefined {
  if (pathname === "/agent-manifest.json" || pathname === "/links.json") return pathname.slice(1);
  if (
    pathname === "/capabilities.json" ||
    pathname === "/offers.json" ||
    pathname === "/llms.txt" ||
    pathname === "/mcp-tools.json" ||
    pathname === "/webmcp-tools.json" ||
    pathname === "/webmcp.js" ||
    pathname === "/.well-known/nsdeploy/site.json"
  ) {
    return pathname.slice(1);
  }
  if (/^\/(?!bundle\/)[^/]+\.network\.json$/.test(pathname)) return pathname.slice(1);
  return undefined;
}

const RUNTIME_HTML_HEADERS = {
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' https://generativelanguage.googleapis.com https://api.deepseek.com; img-src 'self' data:; frame-ancestors 'self' http://127.0.0.1:* http://localhost:*; base-uri 'none'; form-action 'self'",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};

interface AllowedApi {
  baseUrl: string;
  base: URL;
  inputSchema: JsonSchema;
  capability: CapabilityDefinition;
}

async function readBundleFiles(root: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const entries = await readdir(root, { withFileTypes: true, recursive: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const fullPath = resolve(entry.parentPath, entry.name);
    const key = relative(root, fullPath).split(sep).join("/");
    if (key.startsWith("..")) continue;
    const content = await readFile(fullPath, "utf8");
    files.set(key, content);
  }
  return files;
}

function allowedPageUrls(bundle: LoadedBundle): Set<string> {
  const allowed = new Set<string>();
  for (const capability of bundle.capabilities) {
    const invocation = capability.invocation;
    if (invocation.kind === "read_page") {
      allowed.add(invocation.pageUrl);
    } else if (invocation.kind === "navigate") {
      allowed.add(invocation.pageUrl);
      const paths = capability.inputSchema.properties?.path?.enum ?? [];
      for (const path of paths) {
        if (typeof path !== "string") continue;
        try {
          allowed.add(new URL(path, invocation.pageUrl).toString());
        } catch {
          // Ignore malformed paths.
        }
      }
    }
  }
  return allowed;
}

function allowedApiCapabilities(bundle: LoadedBundle): AllowedApi[] {
  const allowed: AllowedApi[] = [];
  for (const capability of bundle.capabilities) {
    if (capability.invocation.kind !== "api_read") continue;
    try {
      const baseUrl = capability.invocation.url;
      allowed.push({ baseUrl, base: new URL(baseUrl), inputSchema: capability.inputSchema, capability });
    } catch {
      // Capability URLs are validated on load, so malformed entries are skipped.
    }
  }
  return allowed;
}

function findAllowedApi(apis: AllowedApi[], rawUrl: string): { api: AllowedApi; urlQuery: Record<string, string> } | undefined {
  const exact = apis.find((item) => item.baseUrl === rawUrl);
  if (exact) return { api: exact, urlQuery: {} };

  let requested: URL;
  try {
    requested = new URL(rawUrl);
  } catch {
    return undefined;
  }
  for (const api of apis) {
    if (requested.origin !== api.base.origin || requested.pathname !== api.base.pathname) continue;
    let baseQueryMatches = true;
    for (const [key, value] of api.base.searchParams) {
      if (requested.searchParams.get(key) !== value) {
        baseQueryMatches = false;
        break;
      }
    }
    if (!baseQueryMatches) continue;
    const urlQuery: Record<string, string> = {};
    for (const [key, value] of requested.searchParams) {
      if (!api.base.searchParams.has(key)) urlQuery[key] = value;
    }
    return { api, urlQuery };
  }
  return undefined;
}

function collectApiRequestArgs(
  requestUrl: URL,
  urlQuery: Record<string, string>,
): { ok: boolean; raw: Record<string, unknown>; message?: string } {
  const raw: Record<string, unknown> = { ...urlQuery };
  for (const [key, value] of requestUrl.searchParams) {
    if (key === "url" || key === "args") continue;
    raw[key] = value;
  }
  const rawArgs = requestUrl.searchParams.get("args");
  if (rawArgs !== null && rawArgs !== "") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawArgs) as unknown;
    } catch {
      return { ok: false, raw, message: "Query parameter args must be valid JSON." };
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return { ok: false, raw, message: "Query parameter args must be a JSON object." };
    }
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) raw[key] = value;
  }
  return { ok: true, raw };
}

function errorCode(error: unknown, fallback: string): string {
  return typeof error === "object" && error !== null && "code" in error ? String((error as { code: unknown }).code) : fallback;
}

interface PublicOfferSummary {
  id: string;
  title: string;
  price: Offer["price"];
  availability: Offer["availability"];
  observedAt: string;
  validUntil: string;
}

/** Tier 0 view of the bundle offers: current and not disabled, without evidence or internal fields. */
function buildPublicOffers(
  bundle: LoadedBundle,
  files: Map<string, string>,
): { schemaVersion: string; site: { url: string; title: string }; offers: PublicOfferSummary[] } {
  const agentBundle = buildLoadedAgentBundle(bundle, files);
  const nowMs = Date.now();
  const offers = bundle.offers
    .filter((offer) => offer.status !== "disabled" && Date.parse(offer.validUntil) > nowMs)
    .map((offer) => ({
      id: offer.id,
      title: offer.title,
      price: offer.price,
      availability: offer.availability,
      observedAt: offer.observedAt,
      validUntil: offer.validUntil,
    }));
  return { schemaVersion: OFFERS_SCHEMA_VERSION, site: agentBundle.site, offers };
}

function serveStaticAsset(pathname: string, response: ServerResponse, context: RuntimeRequestContext): boolean {
  const agentFileKey = publicAgentFileKey(pathname);
  if (agentFileKey !== undefined) {
    const content = context.files.get(agentFileKey);
    if (content === undefined) {
      sendError(response, 404, "NOT_FOUND", `Public agent file not found: ${agentFileKey}`, PUBLIC_AGENT_FILE_HEADERS);
      return true;
    }
    const contentType =
      agentFileKey === "llms.txt"
        ? "text/plain; charset=utf-8"
        : agentFileKey === "webmcp.js"
          ? "text/javascript; charset=utf-8"
          : "application/json; charset=utf-8";
    sendText(response, 200, contentType, content, PUBLIC_AGENT_FILE_HEADERS);
    return true;
  }
  if (pathname.startsWith("/fonts/")) {
    const name = pathname.slice("/fonts/".length);
    const font = context.fonts.get(name);
    if (!font) {
      sendError(response, 404, "NOT_FOUND", `Font asset not found: ${name}`);
      return true;
    }
    response.writeHead(200, {
      "content-type": "font/woff2",
      "cache-control": "public, max-age=86400",
      "x-content-type-options": "nosniff",
      "access-control-allow-origin": "*",
    });
    response.end(font);
    return true;
  }
  if (pathname === "/" || pathname === "/index.html") {
    sendText(response, 200, "text/html; charset=utf-8", context.runtimeHtml, RUNTIME_HTML_HEADERS);
    return true;
  }
  if (pathname === "/runtime.js") {
    sendText(response, 200, "text/javascript; charset=utf-8", context.runtimeJs);
    return true;
  }
  if (pathname.startsWith("/bundle/")) {
    const key = pathname.slice("/bundle/".length);
    const content = key.startsWith("..") ? undefined : context.files.get(key);
    if (content === undefined) {
      sendError(response, 404, "NOT_FOUND", `Bundle file not found: ${key}`);
      return true;
    }
    sendText(response, 200, "application/json; charset=utf-8", content, PUBLIC_BUNDLE_HEADERS);
    return true;
  }
  return false;
}

async function handlePageProxy(requestUrl: URL, response: ServerResponse, context: RuntimeRequestContext): Promise<void> {
  const pageUrl = requestUrl.searchParams.get("url") ?? "";
  if (!context.allowedPages.has(pageUrl)) {
    sendError(response, 403, "URL_NOT_ALLOWED", "This URL is not a page of a published capability in this bundle.");
    return;
  }
  try {
    const fetched = await safeFetchHtml(pageUrl, {
      allowLoopback: context.options.allowLoopback ?? false,
      timeoutMs: context.options.timeoutMs,
    });
    const page = extractPage(fetched.body, fetched.url);
    sendJson(response, 200, { url: fetched.url, title: page.title, text: page.text });
  } catch (error) {
    const code = errorCode(error, "PAGE_LOAD_FAILED");
    const message = error instanceof Error ? redactText(error.message) : "Page load failed.";
    sendJson(response, 502, { error: code, message });
  }
}

async function handleApiRead(requestUrl: URL, response: ServerResponse, context: RuntimeRequestContext): Promise<void> {
  const apiUrl = requestUrl.searchParams.get("url") ?? "";
  const match = findAllowedApi(context.allowedApis, apiUrl);
  if (!match) {
    sendError(response, 403, "URL_NOT_ALLOWED", "This URL is not an api_read capability in this bundle.");
    return;
  }
  const collected = collectApiRequestArgs(requestUrl, match.urlQuery);
  if (!collected.ok) {
    sendError(response, 400, "INVALID_ARGUMENTS", collected.message ?? "Invalid query arguments.");
    return;
  }
  const normalized = normalizeApiQueryArguments(match.api.inputSchema, collected.raw);
  if (!normalized.ok) {
    sendError(response, 400, "INVALID_ARGUMENTS", normalized.issues.join(" "));
    return;
  }
  const targetUrl = buildApiReadUrl(match.api.baseUrl, match.api.inputSchema, normalized.args);
  try {
    const fetched = await safeFetchHtml(targetUrl, {
      allowLoopback: context.options.allowLoopback ?? false,
      timeoutMs: context.options.timeoutMs,
      allowedContentTypes: ["application/json", "text/plain"],
      maxBytes: 200_000,
      maxRedirects: 2,
    });
    sendJson(response, 200, { url: fetched.url, status: fetched.status, contentType: fetched.contentType, text: fetched.body });
  } catch (error) {
    const code = errorCode(error, "API_LOAD_FAILED");
    const message = error instanceof Error ? redactText(error.message) : "API load failed.";
    sendJson(response, 502, { error: code, message });
  }
}

/** The address the caller used, so the card names an endpoint on the same origin the caller can reach. */
function requestOrigin(request: IncomingMessage): string {
  const fallback = `http://127.0.0.1:${request.socket.localPort ?? 80}`;
  const candidate = `http://${request.headers.host ?? ""}`;
  return URL.canParse(candidate) ? new URL(candidate).origin : fallback;
}

async function handle(request: IncomingMessage, response: ServerResponse, context: RuntimeRequestContext): Promise<void> {
  if (context.rateLimiter) {
    const decision = context.rateLimiter.check(request.socket.remoteAddress ?? "unknown");
    if (!decision.allowed) {
      sendError(response, 429, "RATE_LIMITED", "Too many requests. Retry later.", {
        "retry-after": String(decision.retryAfterSeconds),
      });
      return;
    }
  }
  const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
  let pathname: string;
  try {
    pathname = decodeURIComponent(requestUrl.pathname);
  } catch {
    sendError(response, 400, "INVALID_URL", "Malformed request path.");
    return;
  }

  if (
    request.method === "OPTIONS" &&
    (pathname.startsWith("/bundle/") ||
      publicAgentFileKey(pathname) !== undefined ||
      pathname === "/.well-known/xvois-offers.json" ||
      pathname === A2A_CARD_PATH)
  ) {
    sendEmpty(response, 204, PUBLIC_BUNDLE_HEADERS);
    return;
  }
  const protectedRoute = pathname.startsWith("/api/") || pathname === A2A_ENDPOINT_PATH;
  if (protectedRoute && !isAllowedOrigin(request, context.options.allowedOrigins)) {
    sendError(response, 403, "FORBIDDEN_ORIGIN", "Cross-origin API requests are not allowed.");
    return;
  }
  if (protectedRoute && !isAuthorizedRequest(request, context.options.authToken)) {
    sendError(response, 401, "UNAUTHORIZED", "A valid access token is required.", { "www-authenticate": "Bearer" });
    return;
  }
  if (request.method === "POST" && pathname === A2A_ENDPOINT_PATH) {
    if (!context.a2a) {
      sendError(response, 404, "NOT_FOUND", "The A2A endpoint is disabled.");
      return;
    }
    const body = await readTextBody(request, 64_000);
    if (!body.ok) {
      sendError(response, body.status, body.error, body.message);
      return;
    }
    const result = await handleA2aRequest({ body: body.text, headers: request.headers, actions: context.a2a.actions });
    if (result.body === null) sendEmpty(response, result.status);
    else sendJson(response, result.status, result.body);
    return;
  }
  if (request.method !== "GET") {
    sendError(response, 405, "METHOD_NOT_ALLOWED", "Only GET is supported.");
    return;
  }
  if (pathname === A2A_CARD_PATH) {
    if (!context.a2a) {
      sendError(response, 404, "NOT_FOUND", "The A2A endpoint is disabled.");
      return;
    }
    const card = buildA2aAgentCard(context.a2a.bundle, {
      endpointUrl: new URL(A2A_ENDPOINT_PATH, requestOrigin(request)).toString(),
      ...(context.options.authToken?.trim() ? { bearerAuth: { description: "The access token of this XVOIS runtime." } } : {}),
    });
    sendJson(response, 200, card, PUBLIC_BUNDLE_HEADERS);
    return;
  }
  if (pathname === "/.well-known/xvois-offers.json") {
    sendJson(response, 200, buildPublicOffers(context.bundle, context.files), PUBLIC_BUNDLE_HEADERS);
    return;
  }
  if (serveStaticAsset(pathname, response, context)) return;
  if (pathname === "/api/page") {
    await handlePageProxy(requestUrl, response, context);
    return;
  }
  if (pathname === "/api/read") {
    await handleApiRead(requestUrl, response, context);
    return;
  }
  sendError(response, 404, "NOT_FOUND", "Unknown route.");
}

function buildLoadedAgentBundle(bundle: LoadedBundle, files: Map<string, string>): AgentBundle {
  let raw: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(files.get("agent-manifest.json") ?? "{}") as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) raw = parsed as Record<string, unknown>;
  } catch {
    // Fall back to bundle metadata when the manifest was not readable.
  }
  const xvois = typeof raw.xvois === "object" && raw.xvois !== null ? (raw.xvois as Record<string, unknown>) : {};
  const siteRaw = typeof xvois.site === "object" && xvois.site !== null ? (xvois.site as Record<string, unknown>) : {};
  const siteUrl = typeof siteRaw.url === "string" ? siteRaw.url : "https://xvois.invalid/";
  const siteTitle = typeof siteRaw.title === "string" ? siteRaw.title : siteUrl;
  return {
    bundleVersion: typeof xvois.bundleVersion === "string" ? xvois.bundleVersion : "0.0.0",
    generatedAt: typeof xvois.generatedAt === "string" ? xvois.generatedAt : new Date(0).toISOString(),
    site: { url: siteUrl, title: siteTitle },
    networkName: bundle.manifest.name,
    frontAgent: bundle.manifest.front_man,
    capabilities: bundle.capabilities,
    heldBack: bundle.heldBack,
    offers: bundle.offers,
  };
}

function createA2aContext(bundle: LoadedBundle, files: Map<string, string>, options: ServeOptions): RuntimeRequestContext["a2a"] {
  if (options.a2a === false) return null;
  const a2aOptions = options.a2a ?? {};
  let provider = a2aOptions.provider;
  if (!provider) {
    provider = createProviderFromEnv();
  }
  const grantedScopes = a2aOptions.grantedScopes ?? ["site:read"];
  const userConfirmed = a2aOptions.userConfirmed ?? false;
  const loadPage: PageLoader = async (url, loaderContext) => {
    const fetched = await safeFetchHtml(url, {
      allowLoopback: options.allowLoopback ?? false,
      timeoutMs: options.timeoutMs,
      ...(loaderContext?.signal ? { signal: loaderContext.signal } : {}),
    });
    const page = extractPage(fetched.body, fetched.url);
    return { url: fetched.url, title: page.title, text: page.text };
  };
  const loadApi: ApiLoader = async (url, loaderContext) => {
    const fetched = await safeFetchHtml(url, {
      allowLoopback: options.allowLoopback ?? false,
      timeoutMs: options.timeoutMs,
      allowedContentTypes: ["application/json", "text/plain"],
      maxBytes: 200_000,
      maxRedirects: 2,
      ...(loaderContext?.signal ? { signal: loaderContext.signal } : {}),
    });
    return { url: fetched.url, status: fetched.status, contentType: fetched.contentType, text: fetched.body };
  };
  const actions = createSkillActions({
    bundle: { capabilities: bundle.capabilities, heldBack: bundle.heldBack },
    invoke: async ({ capabilityId, args, signal }) => {
      const outcome = await invokeCapability({
        bundle,
        capabilityId,
        args,
        grantedScopes,
        userConfirmed,
        ...(provider ? { provider } : {}),
        ...(signal ? { signal } : {}),
        loadPage,
        loadApi,
      });
      return {
        ok: outcome.ok,
        ...(outcome.answer !== undefined ? { answer: outcome.answer } : {}),
        ...(outcome.sourceUrl !== undefined ? { sourceUrl: outcome.sourceUrl } : {}),
        ...(outcome.error ? { error: outcome.error } : {}),
      };
    },
  });
  return { actions, bundle: buildLoadedAgentBundle(bundle, files) };
}

/**
 * Minimal local runtime host: serves the bundle files, the static browser runtime,
 * and proxies limited to URLs declared by published capabilities.
 * The visitor's model API key (DeepSeek or Gemini) never reaches this server: the user enters it in the browser.
 */
export async function startRuntimeServer(bundleDir: string, options: ServeOptions = {}): Promise<RuntimeServer> {
  const root = resolve(bundleDir);
  const bundle = await loadBundleDirectory(root);
  if (bundle.issues.length > 0) {
    throw new Error(`Bundle has invalid capabilities: ${bundle.issues.join(" ")}`);
  }
  const bindHost = options.host ?? "127.0.0.1";
  if (!isLoopbackBindHost(bindHost) && !options.authToken?.trim()) {
    throw new Error(`Refusing to bind non-loopback host "${bindHost}" without an auth token. Pass --auth-token or XVOIS_AUTH_TOKEN.`);
  }
  const files = await readBundleFiles(root);
  const context: RuntimeRequestContext = {
    files,
    allowedPages: allowedPageUrls(bundle),
    allowedApis: allowedApiCapabilities(bundle),
    options,
    bundle,
    runtimeHtml: await readBrowserAsset("runtime.html"),
    runtimeJs: await readBrowserAsset("runtime.js"),
    fonts: await readBrowserFonts(),
    rateLimiter:
      options.rateLimit === false ? null : new FixedWindowRateLimiter(options.rateLimit ?? { windowMs: 60_000, maxRequests: 120 }),
    a2a: createA2aContext(bundle, files, options),
  };
  const port = options.port ?? 4173;
  const log = options.log ?? defaultRequestLog;
  const requestTimeoutMs = options.requestTimeoutMs ?? 15_000;

  const server = createServer((request, response) => {
    const startedAt = Date.now();
    const requestId = createRequestId();
    response.setHeader("x-request-id", requestId);
    const path = (request.url ?? "/").split("?")[0] ?? "/";
    void (async () => {
      try {
        await handle(request, response, context);
      } catch (error: unknown) {
        sendJson(response, 500, {
          error: "INTERNAL_ERROR",
          message: redactText(error instanceof Error ? error.message : "Internal error."),
        });
      } finally {
        log({
          at: new Date().toISOString(),
          requestId,
          method: request.method ?? "GET",
          path,
          status: response.statusCode,
          durationMs: Date.now() - startedAt,
        });
      }
    })();
  });
  server.requestTimeout = requestTimeoutMs;
  server.headersTimeout = requestTimeoutMs;

  const actualPort = await listenOnHost(server, port, bindHost);
  const displayHost = bindHost === "0.0.0.0" || bindHost === "::" ? "127.0.0.1" : bindHost;
  const urlHost = displayHost.includes(":") && !displayHost.startsWith("[") ? `[${displayHost}]` : displayHost;

  return {
    server,
    port: actualPort,
    url: `http://${urlHost}:${actualPort}/`,
    bundle,
    close: () => closeServer(server),
  };
}
