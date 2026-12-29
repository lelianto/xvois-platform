import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import type { CapabilityDefinition, FetchLike } from "@xvois/compiler";
import type { DnsResolver } from "@xvois/shared";
import { XvoisError, redactText } from "@xvois/shared";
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
  readJsonBody,
  sendError,
  sendJson,
  sendText,
  type RateLimitOptions,
  type RequestLogEntry,
} from "./http.js";
import { compileSite, type CompileOptions } from "./pipeline.js";
import { startRuntimeServer, type RuntimeServer } from "./serve.js";

export interface StudioOptions {
  port?: number;
  host?: string;
  allowedOrigins?: string[];
  authToken?: string;
  allowLoopback?: boolean;
  timeoutMs?: number;
  dataDir?: string;
  maxPages?: number;
  maxDepth?: number;
  maxConcurrentCompiles?: number;
  rateLimit?: RateLimitOptions | false;
  log?: (entry: RequestLogEntry) => void;
  requestTimeoutMs?: number;
  /** Injectable dependencies for tests. */
  fetchImpl?: FetchLike;
  resolver?: DnsResolver;
  now?: () => string;
}

export interface StudioServer {
  server: Server;
  url: string;
  port: number;
  dataDir: string;
  close(): Promise<void>;
}

interface StudioContext {
  options: StudioOptions;
  dataDir: string;
  studioHtml: string;
  studioJs: string;
  fonts: Map<string, Buffer>;
  runtimes: Map<string, RuntimeServer>;
  rateLimiter: FixedWindowRateLimiter | null;
  activeCompiles: number;
  maxConcurrentCompiles: number;
}

const STUDIO_HTML_HEADERS = {
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-src http://127.0.0.1:* http://localhost:*; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};

function capabilitySummary(capability: CapabilityDefinition) {
  const parameters = Object.keys(capability.inputSchema.properties ?? {});
  return {
    id: capability.id,
    name: capability.name,
    description: capability.description,
    kind: capability.invocation.kind,
    status: capability.status,
    riskLevel: capability.riskLevel,
    source: capability.source.adapter,
    permissions: capability.permissions.map((permission) => permission.scope),
    parameters,
    queryParameters: capability.invocation.kind === "api_read" ? parameters : [],
    execution: capability.execution.adapter,
    verification: capability.verification.strategy,
  };
}

function compileErrorStatus(error: unknown): number {
  if (!(error instanceof XvoisError)) return 500;
  switch (error.code) {
    case "INVALID_URL":
    case "BLOCKED_URL":
    case "BLOCKED_BY_ROBOTS":
    case "VALIDATION_FAILED":
    case "UNSUPPORTED_CONTENT_TYPE":
      return 400;
    default:
      return 502;
  }
}

async function writeBundleFiles(directory: string, files: Record<string, string>): Promise<void> {
  for (const [relativePath, content] of Object.entries(files)) {
    const target = resolve(directory, relativePath);
    if (target !== directory && !target.startsWith(`${directory}${sep}`)) continue;
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
}

async function runCompileRequest(request: IncomingMessage, response: ServerResponse, context: StudioContext): Promise<void> {
  const body = await readJsonBody(request);
  if (!body.ok) {
    sendError(response, body.status, body.error, body.message);
    return;
  }
  if (typeof body.value !== "object" || body.value === null || Array.isArray(body.value)) {
    sendError(response, 400, "INVALID_ARGUMENTS", "Request body must be a JSON object.");
    return;
  }
  const rawUrl = (body.value as Record<string, unknown>).url;
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    sendError(response, 400, "INVALID_ARGUMENTS", "A website URL is required.");
    return;
  }
  const url = rawUrl.trim();
  if (url.length > 2048) {
    sendError(response, 400, "INVALID_ARGUMENTS", "Website URL is too long.");
    return;
  }

  let result: Awaited<ReturnType<typeof compileSite>>;
  try {
    const compileOptions: CompileOptions = {
      maxPages: context.options.maxPages ?? 3,
      maxDepth: context.options.maxDepth ?? 1,
      allowLoopback: context.options.allowLoopback ?? false,
      timeoutMs: context.options.timeoutMs,
      fetchImpl: context.options.fetchImpl,
      resolver: context.options.resolver,
      ...(context.options.now ? { now: context.options.now() } : {}),
    };

    result = await compileSite(url, compileOptions);
  } catch (error) {
    const code = error instanceof XvoisError ? error.code : "COMPILE_FAILED";
    const message = redactText(error instanceof Error ? error.message : "Compilation failed.");
    sendError(response, compileErrorStatus(error), code, message);
    return;
  }

  const digest = createHash("sha256").update(url).digest("hex").slice(0, 10);
  const bundleId = `${result.bundle.networkName}_${digest}`;
  const bundleDir = resolve(context.dataDir, "bundles", bundleId);
  await writeBundleFiles(bundleDir, result.artifacts);

  const existing = context.runtimes.get(bundleId);
  if (existing) {
    await existing.close().catch(() => undefined);
    context.runtimes.delete(bundleId);
  }
  const runtime = await startRuntimeServer(bundleDir, {
    port: 0,
    allowLoopback: context.options.allowLoopback ?? false,
    timeoutMs: context.options.timeoutMs,
    log: context.options.log,
    rateLimit: context.options.rateLimit,
  });
  context.runtimes.set(bundleId, runtime);

  sendJson(response, 200, {
    bundleId,
    bundleDir,
    runtimeUrl: runtime.url,
    site: result.bundle.site,
    stats: {
      pagesCrawled: result.crawl.snapshots.length,
      pagesSkipped: result.crawl.skipped.length,
      discovered: result.capabilities.length,
      published: result.bundle.capabilities.length,
      heldBack: result.bundle.heldBack.length,
      artifactsWritten: Object.keys(result.artifacts).length,
      artifactCheck: result.artifactCheck,
    },
    published: result.bundle.capabilities.map(capabilitySummary),
    heldBack: result.bundle.heldBack.map((capability) => ({
      ...capabilitySummary(capability),
      gateReasons: result.gates[capability.id]?.reasons ?? [],
    })),
    adapters: result.discovery.adapters.map((adapter) => ({
      adapter: adapter.adapter,
      url: adapter.url,
      status: adapter.status,
      detail: adapter.detail,
      findings: adapter.findings.length,
    })),
  });
}

async function handleCompile(request: IncomingMessage, response: ServerResponse, context: StudioContext): Promise<void> {
  if (context.activeCompiles >= context.maxConcurrentCompiles) {
    sendError(response, 429, "COMPILE_BUSY", "A compile is already running. Retry after it finishes.", { "retry-after": "1" });
    return;
  }
  context.activeCompiles += 1;
  try {
    await runCompileRequest(request, response, context);
  } finally {
    context.activeCompiles -= 1;
  }
}

async function handleStudio(request: IncomingMessage, response: ServerResponse, context: StudioContext): Promise<void> {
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
  if (pathname.startsWith("/api/") && !isAllowedOrigin(request, context.options.allowedOrigins)) {
    sendError(response, 403, "FORBIDDEN_ORIGIN", "Cross-origin API requests are not allowed.");
    return;
  }
  if (pathname.startsWith("/api/") && !isAuthorizedRequest(request, context.options.authToken)) {
    sendError(response, 401, "UNAUTHORIZED", "A valid access token is required.", { "www-authenticate": "Bearer" });
    return;
  }

  if (request.method === "GET") {
    if (pathname.startsWith("/fonts/")) {
      const name = pathname.slice("/fonts/".length);
      const font = context.fonts.get(name);
      if (!font) {
        sendError(response, 404, "NOT_FOUND", `Font asset not found: ${name}`);
        return;
      }
      response.writeHead(200, {
        "content-type": "font/woff2",
        "cache-control": "public, max-age=86400",
        "x-content-type-options": "nosniff",
      });
      response.end(font);
      return;
    }
    if (pathname === "/" || pathname === "/index.html") {
      sendText(response, 200, "text/html; charset=utf-8", context.studioHtml, STUDIO_HTML_HEADERS);
      return;
    }
    if (pathname === "/studio.js") {
      sendText(response, 200, "text/javascript; charset=utf-8", context.studioJs);
      return;
    }
    sendError(response, 404, "NOT_FOUND", "Unknown route.");
    return;
  }
  if (request.method === "POST" && pathname === "/api/compile") {
    await handleCompile(request, response, context);
    return;
  }
  sendError(response, 405, "METHOD_NOT_ALLOWED", "Only GET and POST /api/compile are supported.");
}

/** Local Studio host: compile a website and open its generated runtime in one place. */
export async function startStudioServer(options: StudioOptions = {}): Promise<StudioServer> {
  const bindHost = options.host ?? "127.0.0.1";
  if (!isLoopbackBindHost(bindHost) && !options.authToken?.trim()) {
    throw new Error(`Refusing to bind non-loopback host "${bindHost}" without an auth token. Pass --auth-token or XVOIS_AUTH_TOKEN.`);
  }
  const dataDir = resolve(options.dataDir ?? ".xvois-data");
  const context: StudioContext = {
    options,
    dataDir,
    studioHtml: await readBrowserAsset("studio.html"),
    studioJs: await readBrowserAsset("studio.js"),
    fonts: await readBrowserFonts(),
    runtimes: new Map(),
    rateLimiter:
      options.rateLimit === false ? null : new FixedWindowRateLimiter(options.rateLimit ?? { windowMs: 60_000, maxRequests: 120 }),
    activeCompiles: 0,
    maxConcurrentCompiles: Math.max(1, options.maxConcurrentCompiles ?? 1),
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
        await handleStudio(request, response, context);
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
    dataDir,
    close: async () => {
      await Promise.all([...context.runtimes.values()].map((runtime) => runtime.close().catch(() => undefined)));
      context.runtimes.clear();
      await closeServer(server);
    },
  };
}
