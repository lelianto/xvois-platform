import type { IncomingMessage, RequestOptions } from "node:http";
import { XvoisError } from "./errors.js";
import { nodeBuiltin } from "./node-builtin.js";
import { resolveAllowedUrl, type UrlPolicyOptions } from "./ssrf.js";

export interface FetchResponseLike {
  url: string;
  status: number;
  headers: { get(name: string): string | null; entries?(): Iterable<[string, string]> };
  /** Streaming body. When present, reads are bounded chunk by chunk instead of buffering everything. */
  body?: AsyncIterable<Uint8Array | string>;
  text(): Promise<string>;
}

export type FetchLike = (
  url: string,
  init: { redirect: "manual"; signal: AbortSignal; headers: Record<string, string>; method?: string; body?: string | Uint8Array },
) => Promise<FetchResponseLike>;

export interface GuardedRequestOptions extends UrlPolicyOptions {
  /** Defaults to GET. */
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  /** One deadline for DNS, connecting, every redirect, and reading the body. Defaults to 10 seconds. */
  timeoutMs?: number;
  /** Largest accepted response body. Defaults to 1,000,000 bytes. */
  maxBytes?: number;
  /** GET and HEAD only. When not set, a redirect is returned to the caller instead of followed. */
  maxRedirects?: number;
  signal?: AbortSignal;
  /** Runs on the final response before its body is read. Throw to refuse it. */
  checkResponse?: (response: Pick<FetchResponseLike, "status" | "headers"> & { url: string }) => void;
  /** Replaces the pinned connection in tests. URL checks, redirects, and limits still apply. */
  fetchImpl?: FetchLike;
}

export interface GuardedResponse {
  /** The URL that answered, after redirects. */
  url: string;
  status: number;
  headers: FetchResponseLike["headers"];
  body: Uint8Array;
  text(): string;
}

type RawResponse = Omit<FetchResponseLike, "text"> & Partial<Pick<FetchResponseLike, "text">>;

/** Set by the client itself. A caller that could set these could change where or how the request is framed. */
const MANAGED_HEADERS = new Set([
  "accept-encoding",
  "connection",
  "content-length",
  "expect",
  "host",
  "keep-alive",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/** The only caller headers that follow a redirect to another origin. */
const CROSS_ORIGIN_HEADERS = new Set(["accept", "accept-language", "user-agent"]);

function filterHeaders(headers: Record<string, string>, keep: (name: string) => boolean): Record<string, string> {
  const lowerCased = Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value] as const);
  return Object.fromEntries(lowerCased.filter(([name]) => keep(name)));
}

function withAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error("Aborted"));
    if (signal.aborted) onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** Sends one request to the given addresses only. The hostname is still used for TLS and the Host header. */
function pinnedFetch(url: URL, addresses: string[], init: Parameters<FetchLike>[1]): Promise<RawResponse> {
  const { isIP } = nodeBuiltin("node:net");
  const records = addresses.map((address) => ({ address, family: isIP(address) }));
  const lookup = (_host: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
    if (options.all) callback(null, records);
    else callback(null, records[0]?.address, records[0]?.family);
  };
  const options: RequestOptions = {
    method: init.method,
    headers: {
      ...init.headers,
      "accept-encoding": "identity",
      ...(init.body === undefined ? {} : { "content-length": Buffer.byteLength(init.body) }),
    },
    signal: init.signal,
    // A shared agent could hand back a socket that an earlier request opened to a different address.
    agent: false,
    lookup: lookup as RequestOptions["lookup"],
  };
  return new Promise((resolve, reject) => {
    const onResponse = (response: IncomingMessage) => {
      // Reads report their own errors. This one catches a stream that nobody is reading any more.
      response.on("error", () => undefined);
      const headers = new Headers();
      for (const [name, value] of Object.entries(response.headers)) {
        for (const item of Array.isArray(value) ? value : [value ?? ""]) headers.append(name, item);
      }
      resolve({ url: url.toString(), status: response.statusCode ?? 0, headers, body: response });
    };
    const { request } = url.protocol === "https:" ? nodeBuiltin("node:https") : nodeBuiltin("node:http");
    request(url, options, onResponse).on("error", reject).end(init.body);
  });
}

async function readLimited(response: RawResponse, maxBytes: number, signal: AbortSignal): Promise<Buffer> {
  const tooLarge = () => new XvoisError("RESPONSE_TOO_LARGE", `Response exceeds ${maxBytes} bytes`);
  const declaredLength = response.headers.get("content-length")?.trim();
  if (declaredLength && /^\d+$/.test(declaredLength) && Number(declaredLength) > maxBytes) throw tooLarge();
  if (!response.body) {
    const body = Buffer.from(response.text ? await withAbort(response.text(), signal) : "", "utf8");
    if (body.length > maxBytes) throw tooLarge();
    return body;
  }

  const iterator = response.body[Symbol.asyncIterator]();
  const chunks: Buffer[] = [];
  let received = 0;
  let finished = false;
  try {
    while (true) {
      const next = await withAbort(iterator.next(), signal);
      if (next.done) break;
      const chunk = typeof next.value === "string" ? Buffer.from(next.value, "utf8") : Buffer.from(next.value);
      received += chunk.length;
      if (received > maxBytes) throw tooLarge();
      chunks.push(chunk);
    }
    finished = true;
  } finally {
    // Not awaited: a stalled source may never answer.
    if (!finished) void Promise.resolve(iterator.return?.()).catch(() => undefined);
  }
  return Buffer.concat(chunks, received);
}

/**
 * The one HTTP client for URLs that a site, seller, or buyer supplied: crawling, action handlers, webhooks, and
 * domain checks. It resolves the host once, refuses it when any address is not public, and connects only to the
 * addresses it checked, so DNS cannot change the target in between. Each redirect is checked the same way. HTTP
 * error statuses are returned, not thrown. Throws `XvoisError` with `BLOCKED_URL`, `INVALID_URL`, `FETCH_FAILED`,
 * `FETCH_TIMEOUT`, `REQUEST_CANCELLED`, `RESPONSE_TOO_LARGE`, or `TOO_MANY_REDIRECTS`.
 */
export async function guardedRequest(rawUrl: string, options: GuardedRequestOptions = {}): Promise<GuardedResponse> {
  const { maxRedirects, timeoutMs = 10_000, maxBytes = 1_000_000, body } = options;
  const method = (options.method ?? "GET").toUpperCase();
  if (maxRedirects !== undefined && method !== "GET" && method !== "HEAD") {
    throw new XvoisError("INVALID_ARGUMENTS", `Redirects are not followed for ${method} requests.`);
  }
  let headers = filterHeaders(options.headers ?? {}, (name) => !MANAGED_HEADERS.has(name));
  let currentUrl = rawUrl;
  let label = "the requested URL";

  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), timeoutMs);
  const running = AbortSignal.any([deadline.signal, ...(options.signal ? [options.signal] : [])]);
  try {
    for (let redirects = 0; ; redirects += 1) {
      const { url, addresses } = await withAbort(resolveAllowedUrl(currentUrl, options), running);
      label = `${url.origin}${url.pathname}`;
      const hop = new AbortController();
      const signal = AbortSignal.any([running, hop.signal]);
      try {
        const init = { redirect: "manual" as const, signal, headers, method, ...(body === undefined ? {} : { body }) };
        const send: Promise<RawResponse> = options.fetchImpl ? options.fetchImpl(url.toString(), init) : pinnedFetch(url, addresses, init);
        const response = await withAbort(send, signal);

        if (maxRedirects !== undefined && response.status >= 300 && response.status < 400) {
          const location = response.headers.get("location");
          if (!location) throw new XvoisError("FETCH_FAILED", `Redirect without location from ${label}`);
          if (redirects >= maxRedirects) throw new XvoisError("TOO_MANY_REDIRECTS", `Too many redirects (max ${maxRedirects})`);
          if (!URL.canParse(location, url.href)) throw new XvoisError("INVALID_URL", `Redirect to an invalid URL from ${label}`);
          const next = new URL(location, url);
          if (next.origin !== url.origin) headers = filterHeaders(headers, (name) => CROSS_ORIGIN_HEADERS.has(name));
          currentUrl = next.toString();
          continue;
        }

        const finalUrl = response.url || url.toString();
        options.checkResponse?.({ url: finalUrl, status: response.status, headers: response.headers });
        const received = await readLimited(response, maxBytes, signal);
        return {
          url: finalUrl,
          status: response.status,
          headers: response.headers,
          body: received,
          text: () => received.toString("utf8"),
        };
      } finally {
        hop.abort(); // closes the socket on every way out
      }
    }
  } catch (error) {
    if (error instanceof XvoisError) throw error;
    if (options.signal?.aborted) throw new XvoisError("REQUEST_CANCELLED", "Request was cancelled.");
    if (deadline.signal.aborted) throw new XvoisError("FETCH_TIMEOUT", `Request timed out after ${timeoutMs} ms for ${label}`);
    const reason = (error as NodeJS.ErrnoException | undefined)?.code;
    throw new XvoisError("FETCH_FAILED", `Request failed for ${label}${reason ? ` (${reason})` : ""}`);
  } finally {
    clearTimeout(timer);
  }
}
