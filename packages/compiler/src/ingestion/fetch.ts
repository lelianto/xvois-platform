import { XvoisError, XVOIS_VERSION, guardedRequest, type FetchLike, type UrlPolicyOptions } from "@xvois/shared";

export type { FetchLike, FetchResponseLike } from "@xvois/shared";

export interface SafeFetchOptions extends UrlPolicyOptions {
  fetchImpl?: FetchLike;
  maxRedirects?: number;
  maxBytes?: number;
  timeoutMs?: number;
  allowedContentTypes?: string[];
  /** External cancellation, propagated to the underlying request and body read. */
  signal?: AbortSignal;
}

export interface FetchedPage {
  url: string;
  status: number;
  contentType: string;
  body: string;
}

const DEFAULT_MAX_REDIRECTS = 3;
const DEFAULT_MAX_BYTES = 2_000_000;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_CONTENT_TYPES = ["text/html", "application/xhtml+xml"];

/** Fetches one page through the shared guarded client, and refuses error statuses and other content types. */
export async function safeFetchHtml(rawUrl: string, options: SafeFetchOptions = {}): Promise<FetchedPage> {
  const allowedTypes = options.allowedContentTypes ?? DEFAULT_CONTENT_TYPES;
  let contentType = "";
  const response = await guardedRequest(rawUrl, {
    allowLoopback: options.allowLoopback,
    resolver: options.resolver,
    fetchImpl: options.fetchImpl,
    signal: options.signal,
    maxRedirects: options.maxRedirects ?? DEFAULT_MAX_REDIRECTS,
    maxBytes: options.maxBytes ?? DEFAULT_MAX_BYTES,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    headers: {
      accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
      "user-agent": `XVOIS-Compiler/${XVOIS_VERSION}`,
    },
    checkResponse: ({ url, status, headers }) => {
      if (status >= 400) throw new XvoisError("FETCH_FAILED", `HTTP ${status} for ${url}`, { status });
      contentType = (headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
      if (!allowedTypes.includes(contentType)) {
        throw new XvoisError("UNSUPPORTED_CONTENT_TYPE", `Unsupported content type "${contentType || "unknown"}" for ${url}`);
      }
    },
  });
  return { url: response.url, status: response.status, contentType, body: response.text() };
}
