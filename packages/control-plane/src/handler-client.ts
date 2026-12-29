import { XvoisError, guardedRequest, type DnsResolver } from "@xvois/shared";
import type { ActionHandlerRecord, HandlerHttpRequest, HandlerHttpResponse, InvokeHttpHandlerInput } from "./types.js";

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_RESPONSE_BYTES = 1_000_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeUrlForMessage(request: HandlerHttpRequest): string {
  try {
    const url = new URL(request.url);
    return `${url.origin}${url.pathname}`;
  } catch {
    return "handler URL";
  }
}

function appendScalarQuery(url: URL, args: Record<string, unknown>): void {
  for (const key of Object.keys(args).sort()) {
    const value = args[key];
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      url.searchParams.set(key, String(value));
    }
  }
}

function buildHeaders(
  handler: ActionHandlerRecord,
  env: Record<string, string | undefined>,
  hasBody: boolean,
  idempotencyKey: string,
): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(handler.headers ?? {})) {
    if (typeof value === "string") headers[key.toLowerCase()] = value;
  }
  headers["idempotency-key"] = idempotencyKey;
  if (hasBody) headers["content-type"] = "application/json";
  if (handler.authEnv) {
    const credential = env[handler.authEnv];
    if (typeof credential !== "string" || credential.trim() === "") {
      throw new XvoisError("CONFIG_ERROR", `Handler credential env var ${handler.authEnv} is not set.`);
    }
    const headerName = (handler.authHeader ?? "authorization").toLowerCase();
    headers[headerName] = credential;
  }
  return headers;
}

/** Builds the deterministic HTTP request for an owner-registered action handler. */
export function buildHandlerRequest(input: InvokeHttpHandlerInput): HandlerHttpRequest {
  const method = (input.handler.method || "POST").toUpperCase();
  const args = isRecord(input.args) ? input.args : {};
  let url: URL;
  try {
    url = new URL(input.handler.url);
  } catch {
    throw new XvoisError("INVALID_URL", `Not a valid handler URL: ${input.handler.url}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new XvoisError("INVALID_URL", `Handler URL must use http or https: ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new XvoisError("BLOCKED_URL", "Handler URLs with embedded credentials are not allowed.");
  }
  const hasBody = method !== "GET" && method !== "HEAD";
  if (!hasBody) appendScalarQuery(url, args);
  const env = input.env ?? process.env;
  const headers = buildHeaders(input.handler, env, hasBody, input.idempotencyKey);
  const body = hasBody
    ? JSON.stringify({
        capabilityId: input.capabilityId,
        arguments: args,
        taskId: input.taskId,
        stepIndex: input.stepIndex,
        idempotencyKey: input.idempotencyKey,
      })
    : undefined;
  return {
    handler: input.handler,
    handlerId: input.handler.id,
    capabilityId: input.capabilityId,
    method,
    url: url.toString(),
    headers,
    ...(body !== undefined ? { body } : {}),
    taskId: input.taskId,
    stepIndex: input.stepIndex,
    idempotencyKey: input.idempotencyKey,
    args,
  };
}

export interface SendHttpRequestOptions {
  allowLoopback?: boolean;
  timeoutMs?: number;
  maxResponseBytes?: number;
  /** Injectable DNS resolver for tests. */
  resolver?: DnsResolver;
}

/** Sends a built handler request through the guarded client. A redirect is returned, never followed. */
export async function sendHttpRequest(request: HandlerHttpRequest, options: SendHttpRequestOptions = {}): Promise<HandlerHttpResponse> {
  const timeoutMs = options.timeoutMs ?? request.handler.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxResponseBytes ?? request.handler.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  try {
    const response = await guardedRequest(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body,
      allowLoopback: options.allowLoopback ?? false,
      resolver: options.resolver,
      timeoutMs,
      maxBytes,
    });
    return {
      status: response.status,
      contentType: response.headers.get("content-type") ?? "",
      headers: Object.fromEntries(response.headers.entries?.() ?? []),
      body: response.text(),
    };
  } catch (error) {
    if (!(error instanceof XvoisError)) throw error;
    const label = `Handler ${request.method} ${safeUrlForMessage(request)}`;
    if (error.code === "RESPONSE_TOO_LARGE") throw new XvoisError(error.code, `Handler response exceeds ${maxBytes} bytes.`);
    if (error.code === "FETCH_TIMEOUT") throw new XvoisError(error.code, `${label} timed out after ${timeoutMs} ms.`);
    if (error.code === "FETCH_FAILED") throw new XvoisError(error.code, `${label} failed: ${error.message}`);
    throw error;
  }
}

/** Invokes one owner-registered HTTP action handler with idempotency, SSRF checks, and bounded reads. */
export async function invokeHttpHandler(input: InvokeHttpHandlerInput): Promise<HandlerHttpResponse> {
  const request = buildHandlerRequest(input);
  return sendHttpRequest(request, {
    allowLoopback: input.allowLoopback ?? false,
    timeoutMs: input.timeoutMs ?? input.handler.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxResponseBytes: input.maxResponseBytes ?? input.handler.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES,
  });
}
