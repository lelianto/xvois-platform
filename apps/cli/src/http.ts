import { randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { isLoopbackHostname } from "@xvois/shared";

const SECURITY_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
} as const;

export interface RequestLogEntry {
  at: string;
  requestId: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
}

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
}

export function createRequestId(): string {
  return randomUUID();
}

export function defaultRequestLog(entry: RequestLogEntry): void {
  console.log(JSON.stringify(entry));
}

/** Fixed-window per-key limiter for the local runtime host. */
export class FixedWindowRateLimiter {
  private readonly buckets = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly options: RateLimitOptions,
    private readonly now: () => number = Date.now,
  ) {}

  check(key: string): { allowed: boolean; retryAfterSeconds: number } {
    const current = this.now();
    if (this.buckets.size > 1000) {
      for (const [bucketKey, bucket] of this.buckets) {
        if (bucket.resetAt <= current) this.buckets.delete(bucketKey);
      }
    }
    let bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= current) {
      bucket = { count: 0, resetAt: current + this.options.windowMs };
      this.buckets.set(key, bucket);
    }
    if (bucket.count >= this.options.maxRequests) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - current) / 1000)) };
    }
    bucket.count += 1;
    return { allowed: true, retryAfterSeconds: 0 };
  }
}

/** Returns true when the bind host is a loopback hostname/address. */
export function isLoopbackBindHost(host: string): boolean {
  const normalized = host.replace(/^\[|\]$/g, "").toLowerCase();
  return normalized === "127.0.0.1" || normalized === "localhost" || normalized === "::1";
}

function constantTimeEquals(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

/** Requires a bearer or x-xvois-token credential when an auth token is configured. */
export function isAuthorizedRequest(request: IncomingMessage, configuredToken: string | undefined): boolean {
  const token = configuredToken?.trim();
  if (!token) return true;
  const authorization = request.headers.authorization;
  if (typeof authorization === "string" && authorization.startsWith("Bearer ") && constantTimeEquals(authorization.slice(7), token)) {
    return true;
  }
  const headerToken = request.headers["x-xvois-token"];
  return typeof headerToken === "string" && constantTimeEquals(headerToken, token);
}

/** Browser-originated requests must come from a loopback host or an explicitly allowed origin. */
export function isAllowedOrigin(request: IncomingMessage, allowedOrigins: readonly string[] = []): boolean {
  const origin = request.headers.origin;
  if (origin === undefined) return true;
  if (typeof origin !== "string") return false;
  const host = request.headers.host;
  if (!host) return false;
  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    return false;
  }
  if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") return false;
  if (originUrl.origin !== `${originUrl.protocol}//${host}`) return false;
  if (allowedOrigins.includes(originUrl.origin)) return true;
  return isLoopbackHostname(originUrl.hostname);
}

export function sendJson(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (response.headersSent) return;
  response.writeHead(status, {
    ...SECURITY_HEADERS,
    ...headers,
    "content-type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(body));
}

export function sendText(
  response: ServerResponse,
  status: number,
  contentType: string,
  body: string,
  headers: Record<string, string> = {},
): void {
  if (response.headersSent) return;
  response.writeHead(status, {
    ...SECURITY_HEADERS,
    ...headers,
    "content-type": contentType,
  });
  response.end(body);
}

export function sendEmpty(response: ServerResponse, status: number, headers: Record<string, string> = {}): void {
  if (response.headersSent) return;
  response.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  response.end();
}

export function sendError(
  response: ServerResponse,
  status: number,
  error: string,
  message: string,
  headers: Record<string, string> = {},
): void {
  sendJson(response, status, { error, message }, headers);
}

export type JsonBodyResult = { ok: true; value: unknown } | { ok: false; status: number; error: string; message: string };

export type TextBodyResult = { ok: true; text: string } | { ok: false; status: number; error: string; message: string };

/** Reads a request body as text with an explicit size limit. */
export async function readTextBody(request: IncomingMessage, maxBytes = 16_384): Promise<TextBodyResult> {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of request) {
      const buffer = typeof chunk === "string" ? Buffer.from(chunk) : Buffer.from(chunk as Uint8Array);
      size += buffer.length;
      if (size > maxBytes) {
        return { ok: false, status: 413, error: "PAYLOAD_TOO_LARGE", message: `Request body exceeds ${maxBytes} bytes.` };
      }
      chunks.push(buffer);
    }
  } catch {
    return { ok: false, status: 400, error: "INVALID_REQUEST", message: "Could not read the request body." };
  }
  return { ok: true, text: Buffer.concat(chunks).toString("utf8") };
}

/** Reads and parses a JSON request body with an explicit size limit. */
export async function readJsonBody(request: IncomingMessage, maxBytes = 16_384): Promise<JsonBodyResult> {
  const body = await readTextBody(request, maxBytes);
  if (!body.ok) return body;
  if (body.text === "") {
    return { ok: false, status: 400, error: "INVALID_JSON", message: "Request body is empty." };
  }
  try {
    return { ok: true, value: JSON.parse(body.text) as unknown };
  } catch {
    return { ok: false, status: 400, error: "INVALID_JSON", message: "Request body must be valid JSON." };
  }
}

/** Listens on the requested host (loopback by default) and returns the bound port. */
export async function listenOnHost(server: Server, port: number, host = "127.0.0.1"): Promise<number> {
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, host, () => resolveListen());
  });
  const address = server.address();
  return typeof address === "object" && address ? address.port : port;
}

export function listenOnLoopback(server: Server, port: number): Promise<number> {
  return listenOnHost(server, port, "127.0.0.1");
}

export function closeServer(server: Server): Promise<void> {
  return new Promise<void>((resolveClose, rejectClose) => {
    server.close((error) => (error ? rejectClose(error) : resolveClose()));
  });
}
