import type { Readable, Writable } from "node:stream";
import { createProviderFromEnv, type AiProvider } from "@xvois/ai";
import { extractPage, safeFetchHtml, type CapabilityDefinition } from "@xvois/compiler";
import { buildMcpTools, type McpToolDefinition } from "@xvois/protocol-adapters";
import {
  invokeCapability,
  loadBundleDirectory,
  type ApiLoader,
  type InvocationOutcome,
  type LoaderContext,
  type PageLoader,
} from "@xvois/runtime";
import { XvoisError, XVOIS_VERSION, redactText } from "@xvois/shared";
import { FixedWindowRateLimiter, type RateLimitOptions } from "./http.js";

export const MCP_PROTOCOL_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18"] as const;
export type McpProtocolVersion = (typeof MCP_PROTOCOL_VERSIONS)[number];
export const MCP_LATEST_PROTOCOL_VERSION: McpProtocolVersion = MCP_PROTOCOL_VERSIONS[MCP_PROTOCOL_VERSIONS.length - 1]!;
const SUPPORTED_PROTOCOL_VERSIONS = new Set<string>(MCP_PROTOCOL_VERSIONS);
const SERVER_INFO = { name: "xvois", version: XVOIS_VERSION } as const;

const MAX_MESSAGE_BYTES = 1_000_000;
const DEFAULT_TOOLS_PAGE_SIZE = 50;
const MAX_TOOLS_PAGE_SIZE = 100;

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;
const SERVER_NOT_INITIALIZED = -32002;

const DEFAULT_RATE_LIMIT: RateLimitOptions = { windowMs: 60_000, maxRequests: 120 };

type JsonRpcId = string | number | null;

export interface JsonRpcSuccess {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result: Record<string, unknown>;
}

export interface JsonRpcFailure {
  jsonrpc: "2.0";
  id: JsonRpcId;
  error: { code: number; message: string; data?: unknown };
}

export type JsonRpcResponse = JsonRpcSuccess | JsonRpcFailure;

export interface McpServerOptions {
  bundleDir: string;
  grantedScopes?: string[];
  userConfirmed?: boolean;
  allowLoopback?: boolean;
  timeoutMs?: number;
  model?: string;
  provider?: AiProvider;
  loadPage?: PageLoader;
  loadApi?: ApiLoader;
  /** Per-tool fixed-window limit. Pass false to disable it. */
  rateLimit?: RateLimitOptions | false;
  /** Maximum tools per tools/list page. Defaults to 50, capped at 100. */
  toolsPageSize?: number;
  log?: (line: string) => void;
}

export interface McpSession {
  readonly tools: McpToolDefinition[];
  handle(message: unknown): Promise<JsonRpcResponse | undefined>;
}

export interface McpRunOptions extends McpServerOptions {
  input?: Readable;
  output?: Writable;
}

interface ToolCallSuccess {
  ok: true;
  result: Record<string, unknown>;
}

interface ToolCallFailure {
  ok: false;
  code: number;
  message: string;
}

type ToolCallOutcome = ToolCallSuccess | ToolCallFailure;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJsonRpcId(value: unknown): value is JsonRpcId {
  return value === null || typeof value === "string" || typeof value === "number";
}

/** Client-controlled method names must never forge a second log line or bloat a response. */
function safeMethodLabel(method: string): string {
  return method.replace(/[^A-Za-z0-9_./-]/g, "?").slice(0, 64);
}

function success(id: JsonRpcId, result: Record<string, unknown>): JsonRpcSuccess {
  return { jsonrpc: "2.0", id, result };
}

function failure(id: JsonRpcId, code: number, message: string): JsonRpcFailure {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ offset }), "utf8").toString("base64url");
}

function decodeCursor(value: unknown, toolsLength: number): number | undefined {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) return undefined;
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as unknown;
    if (!isRecord(parsed)) return undefined;
    const offset = parsed.offset;
    if (typeof offset !== "number" || !Number.isInteger(offset) || offset <= 0 || offset >= toolsLength) return undefined;
    return offset;
  } catch {
    return undefined;
  }
}

function createDefaultProvider(options: McpServerOptions): AiProvider | undefined {
  return createProviderFromEnv({ ...(options.model ? { model: options.model } : {}) });
}

async function fetchPage(url: string, options: McpServerOptions, signal?: AbortSignal): Promise<Awaited<ReturnType<PageLoader>>> {
  const fetched = await safeFetchHtml(url, {
    allowLoopback: options.allowLoopback ?? false,
    timeoutMs: options.timeoutMs,
    ...(signal ? { signal } : {}),
  });
  const page = extractPage(fetched.body, fetched.url);
  return { url: fetched.url, title: page.title, text: page.text };
}

async function fetchApi(url: string, options: McpServerOptions, signal?: AbortSignal): Promise<Awaited<ReturnType<ApiLoader>>> {
  const fetched = await safeFetchHtml(url, {
    allowLoopback: options.allowLoopback ?? false,
    timeoutMs: options.timeoutMs,
    allowedContentTypes: ["application/json", "text/plain"],
    maxBytes: 200_000,
    maxRedirects: 2,
    ...(signal ? { signal } : {}),
  });
  return { url: fetched.url, status: fetched.status, contentType: fetched.contentType, text: fetched.body };
}

function initializeResult(params: unknown): Record<string, unknown> {
  const requested = isRecord(params) && typeof params.protocolVersion === "string" ? params.protocolVersion : "";
  return {
    protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.has(requested) ? requested : MCP_LATEST_PROTOCOL_VERSION,
    capabilities: { tools: { listChanged: false } },
    serverInfo: SERVER_INFO,
    instructions: "XVOIS exposes the read-only capabilities published in this bundle. Every call requires its declared scopes.",
  };
}

/**
 * Only read_page results get structured output: the shape is fixed by this runtime.
 * api_read bodies are passed through as text because their OpenAPI output schema is
 * not enforced, and claiming structured output would be a false promise.
 */
function structuredContent(
  capability: CapabilityDefinition,
  outcome: InvocationOutcome,
  text: string,
): Record<string, unknown> | undefined {
  if (capability.invocation.kind === "read_page") {
    return { answer: text, sourceUrl: outcome.sourceUrl ?? "" };
  }
  return undefined;
}

function toolResult(capability: CapabilityDefinition, outcome: InvocationOutcome): Record<string, unknown> {
  const text = outcome.answer ?? "";
  const structured = structuredContent(capability, outcome, text);
  return {
    content: [{ type: "text", text }],
    isError: false,
    ...(structured === undefined ? {} : { structuredContent: structured }),
  };
}

/**
 * MCP session over the published bundle. The runtime stays the only execution path:
 * the session never grants scopes, never changes a capability, and never invents a tool.
 */
export async function createMcpSession(options: McpServerOptions): Promise<McpSession> {
  const bundle = await loadBundleDirectory(options.bundleDir);
  if (bundle.issues.length > 0) {
    throw new XvoisError("VALIDATION_FAILED", `Bundle has invalid capabilities: ${bundle.issues.join(" ")}`);
  }

  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  const tools = buildMcpTools(bundle.capabilities);
  const toolsPageSize = Math.max(1, Math.min(MAX_TOOLS_PAGE_SIZE, Math.floor(options.toolsPageSize ?? DEFAULT_TOOLS_PAGE_SIZE)));
  const provider = options.provider ?? createDefaultProvider(options);
  const loadPage = options.loadPage ?? ((url: string, context?: LoaderContext) => fetchPage(url, options, context?.signal));
  const loadApi = options.loadApi ?? ((url: string, context?: LoaderContext) => fetchApi(url, options, context?.signal));
  const grantedScopes = options.grantedScopes ?? [];
  const rateLimiter = options.rateLimit === false ? null : new FixedWindowRateLimiter(options.rateLimit ?? DEFAULT_RATE_LIMIT);
  const inFlight = new Map<JsonRpcId, AbortController>();
  let initialized = false;

  function listToolsPage(params: unknown): { ok: true; page: McpToolDefinition[]; nextCursor?: string } | { ok: false; message: string } {
    let offset = 0;
    if (params !== undefined) {
      if (!isRecord(params)) return { ok: false, message: "tools/list params must be an object." };
      if (params.cursor !== undefined) {
        const decoded = decodeCursor(params.cursor, tools.length);
        if (decoded === undefined) return { ok: false, message: "Invalid cursor." };
        offset = decoded;
      }
    }
    const end = Math.min(tools.length, offset + toolsPageSize);
    const page = tools.slice(offset, end);
    return end < tools.length ? { ok: true, page, nextCursor: encodeCursor(end) } : { ok: true, page };
  }

  async function callTool(params: unknown, signal?: AbortSignal): Promise<ToolCallOutcome> {
    if (!isRecord(params) || typeof params.name !== "string" || params.name.trim() === "") {
      return { ok: false, code: INVALID_PARAMS, message: "tools/call requires a tool name." };
    }
    const name = params.name;
    const capability = bundle.capabilities.find((item) => item.id === name);
    if (!capability) {
      const heldBack = bundle.heldBack.some((item) => item.id === name);
      return {
        ok: false,
        code: INVALID_PARAMS,
        message: heldBack ? `Capability "${name}" is held back for owner review and cannot run.` : `Unknown tool: "${name}".`,
      };
    }
    const rawArguments = params.arguments ?? {};
    if (!isRecord(rawArguments)) {
      return { ok: false, code: INVALID_PARAMS, message: "tools/call arguments must be an object." };
    }

    const outcome = await invokeCapability({
      bundle,
      capabilityId: name,
      args: rawArguments,
      grantedScopes,
      userConfirmed: options.userConfirmed ?? false,
      ...(provider ? { provider } : {}),
      ...(signal ? { signal } : {}),
      loadPage,
      loadApi,
      onAuthorized: () => {
        if (!rateLimiter) return;
        const decision = rateLimiter.check(name);
        if (!decision.allowed) {
          log(`[mcp] tools/call ${name} rate limited`);
          throw new XvoisError("RATE_LIMITED", `Too many calls to "${name}". Retry in ${decision.retryAfterSeconds}s.`);
        }
      },
    });

    if (!outcome.ok) {
      const code = outcome.error?.code ?? "UNKNOWN";
      const message = redactText(outcome.error?.message ?? "Tool call failed.");
      log(`[mcp] tools/call ${name} failed (${code})`);
      return {
        ok: true,
        result: { content: [{ type: "text", text: `ERROR [${code}]: ${message}` }], isError: true },
      };
    }
    log(`[mcp] tools/call ${name} completed`);
    return { ok: true, result: toolResult(capability, outcome) };
  }

  async function dispatch(method: string, params: unknown, id: JsonRpcId, signal: AbortSignal): Promise<JsonRpcResponse> {
    if (!initialized && method !== "initialize" && method !== "ping" && method !== "notifications/initialized") {
      return failure(id, SERVER_NOT_INITIALIZED, "Server not initialized. Send initialize first.");
    }
    switch (method) {
      case "initialize":
        initialized = true;
        log("[mcp] initialize");
        return success(id, initializeResult(params));
      case "ping":
        return success(id, {});
      case "tools/list": {
        const listed = listToolsPage(params);
        if (!listed.ok) return failure(id, INVALID_PARAMS, listed.message);
        log(`[mcp] tools/list (${listed.page.length}/${tools.length} tools)`);
        return success(id, listed.nextCursor ? { tools: listed.page, nextCursor: listed.nextCursor } : { tools: listed.page });
      }
      case "tools/call": {
        const outcome = await callTool(params, signal);
        return outcome.ok ? success(id, outcome.result) : failure(id, outcome.code, outcome.message);
      }
      case "notifications/initialized":
        return success(id, {});
      default:
        return failure(id, METHOD_NOT_FOUND, `Method not found: ${safeMethodLabel(method)}`);
    }
  }

  function handleCancellation(params: unknown): void {
    if (!isRecord(params)) {
      log("[mcp] ignored malformed cancellation notification");
      return;
    }
    const requestId = params.requestId;
    if (typeof requestId !== "string" && typeof requestId !== "number") {
      log("[mcp] ignored cancellation without a valid requestId");
      return;
    }
    const controller = inFlight.get(requestId);
    if (!controller) return;
    controller.abort();
    const label = typeof requestId === "number" ? String(requestId) : safeMethodLabel(requestId);
    log(`[mcp] cancelled request ${label}`);
  }

  async function handle(message: unknown): Promise<JsonRpcResponse | undefined> {
    if (!isRecord(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
      return failure(isRecord(message) && isJsonRpcId(message.id) ? message.id : null, INVALID_REQUEST, "Invalid JSON-RPC request.");
    }
    const hasId = Object.hasOwn(message, "id");
    if (hasId && !isJsonRpcId(message.id)) {
      return failure(null, INVALID_REQUEST, "Invalid JSON-RPC id.");
    }
    const method = message.method;
    const label = safeMethodLabel(method);

    if (!hasId) {
      if (method === "notifications/cancelled") {
        handleCancellation(message.params);
        return undefined;
      }
      if (!method.startsWith("notifications/")) {
        log(`[mcp] ignored notification for ${label}`);
      }
      return undefined;
    }

    const id = message.id as JsonRpcId;
    const controller = new AbortController();
    inFlight.set(id, controller);
    try {
      const response = await dispatch(method, message.params, id, controller.signal);
      if (controller.signal.aborted) return undefined;
      return response;
    } catch (error) {
      if (controller.signal.aborted) return undefined;
      const text = redactText(error instanceof Error ? error.message : "Internal error.");
      log(`[mcp] ${label} failed: ${text}`);
      return failure(id, INTERNAL_ERROR, text);
    } finally {
      if (inFlight.get(id) === controller) inFlight.delete(id);
    }
  }

  return { tools, handle };
}

/**
 * Reads newline-delimited messages without ever holding more than maxBytes for one line.
 * An oversized line yields null once and the remainder is discarded until the next newline.
 */
async function* readBoundedLines(input: Readable, maxBytes: number): AsyncGenerator<string | null> {
  let pending: Buffer[] = [];
  let pendingBytes = 0;
  let discarding = false;

  const discard = (): null => {
    pending = [];
    pendingBytes = 0;
    return null;
  };

  for await (const raw of input) {
    let chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw), "utf8");
    while (chunk.length > 0) {
      const newline = chunk.indexOf(0x0a);
      if (newline === -1) {
        if (!discarding) {
          if (pendingBytes + chunk.length > maxBytes) {
            discarding = true;
            discard();
          } else {
            pending.push(chunk);
            pendingBytes += chunk.length;
          }
        }
        break;
      }
      const head = chunk.subarray(0, newline);
      chunk = chunk.subarray(newline + 1);
      if (discarding) {
        discarding = false;
        yield null;
        continue;
      }
      if (pendingBytes + head.length > maxBytes) {
        yield discard();
        continue;
      }
      pending.push(head);
      pendingBytes += head.length;
      const text = Buffer.concat(pending, pendingBytes).toString("utf8");
      pending = [];
      pendingBytes = 0;
      yield text;
    }
  }
  if (discarding) yield null;
  else if (pendingBytes > 0) yield Buffer.concat(pending, pendingBytes).toString("utf8");
}

function writeMessage(output: Writable, message: JsonRpcResponse): Promise<void> {
  return new Promise((resolve) => {
    output.write(`${JSON.stringify(message)}\n`, () => resolve());
  });
}

/**
 * Serves one MCP session over newline-delimited JSON-RPC. Requests run concurrently so a slow
 * tool call does not block later messages; notifications/cancelled aborts matching requests.
 * Diagnostics go to stderr only.
 */
export async function runMcpServer(options: McpRunOptions): Promise<void> {
  const session = await createMcpSession(options);
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  let closed = false;

  const closeOnBrokenPipe = () => {
    closed = true;
    input.destroy();
  };
  output.on("error", closeOnBrokenPipe);
  const pending = new Set<Promise<void>>();
  const track = (task: Promise<void>): void => {
    pending.add(task);
    void task.finally(() => pending.delete(task));
  };

  try {
    for await (const line of readBoundedLines(input, MAX_MESSAGE_BYTES)) {
      if (closed) break;
      if (line === null) {
        track(writeMessage(output, failure(null, INVALID_REQUEST, `Message too large: exceeds ${MAX_MESSAGE_BYTES} bytes.`)));
        continue;
      }
      const trimmed = line.trim();
      if (!trimmed) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed) as unknown;
      } catch {
        track(writeMessage(output, failure(null, PARSE_ERROR, "Parse error: the message is not valid JSON.")));
        continue;
      }
      const task = session
        .handle(parsed)
        .then(async (response) => {
          if (!closed && response !== undefined) await writeMessage(output, response);
        })
        .catch((error: unknown) => {
          if (closed) return;
          const text = redactText(error instanceof Error ? error.message : "Internal error.");
          return writeMessage(output, failure(null, INTERNAL_ERROR, text));
        });
      track(task);
    }
  } finally {
    output.off("error", closeOnBrokenPipe);
  }
  await Promise.allSettled([...pending]);
}
