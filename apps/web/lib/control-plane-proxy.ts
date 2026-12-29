import type { ProxyFetchImpl, ProxyFetchResponse, StudioProxyResult } from "./studio-proxy";

export interface ForwardControlPlaneRequestOptions {
  method: string;
  path: string;
  bodyText?: string;
  token: string;
  controlPlaneUrl: string;
  fetchImpl?: ProxyFetchImpl;
}

const ALLOWED_METHODS = new Set(["GET", "POST", "PUT"]);
const SEGMENT_PATTERN = /^[A-Za-z0-9_-]{1,200}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function defaultFetch(
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
): Promise<ProxyFetchResponse> {
  return globalThis.fetch(url, init) as unknown as Promise<ProxyFetchResponse>;
}

/**
 * Forwards a browser request to the local XVOIS control plane API. Runs server-side so
 * the workspace bearer token is attached by the Next.js server and never appears in a
 * cross-origin browser request. Path segments and methods are strictly allowlisted.
 */
export async function forwardControlPlaneRequest(options: ForwardControlPlaneRequestOptions): Promise<StudioProxyResult> {
  const method = options.method.toUpperCase();
  if (!ALLOWED_METHODS.has(method)) {
    return { status: 405, payload: { error: "METHOD_NOT_ALLOWED", message: `Method ${method} is not supported.` } };
  }
  const segments = options.path.split("/").filter(Boolean);
  if (segments.length === 0 || segments.length > 6 || segments.some((segment) => !SEGMENT_PATTERN.test(segment))) {
    return { status: 400, payload: { error: "INVALID_ARGUMENTS", message: "Control plane path is invalid." } };
  }

  let body: string | undefined;
  if (method !== "GET") {
    const raw = options.bodyText?.trim() ? options.bodyText : "{}";
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      return { status: 400, payload: { error: "INVALID_JSON", message: "Request body must be valid JSON." } };
    }
    if (!isRecord(parsed)) {
      return { status: 400, payload: { error: "INVALID_ARGUMENTS", message: "Request body must be a JSON object." } };
    }
    body = JSON.stringify(parsed);
  }

  let endpoint: URL;
  try {
    endpoint = new URL(`/api/${segments.join("/")}`, options.controlPlaneUrl);
    if (endpoint.protocol !== "http:" && endpoint.protocol !== "https:") throw new Error("unsupported protocol");
  } catch {
    return { status: 500, payload: { error: "CONFIG_ERROR", message: "XVOIS_CONTROL_PLANE_URL must be a valid http(s) URL." } };
  }

  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  const token = options.token.trim();
  if (token) headers.authorization = `Bearer ${token}`;

  let response: ProxyFetchResponse;
  try {
    response = await (options.fetchImpl ?? defaultFetch)(endpoint.toString(), {
      method,
      headers,
      ...(body !== undefined ? { body } : {}),
    });
  } catch {
    return {
      status: 502,
      payload: {
        error: "CONTROL_PLANE_UNAVAILABLE",
        message: "Could not reach the local XVOIS control plane API. Start it with: npm run xvois -- control-plane",
      },
    };
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return { status: 502, payload: { error: "UPSTREAM_INVALID_JSON", message: "The control plane API returned invalid JSON." } };
  }
  if (!isRecord(payload)) {
    return { status: 502, payload: { error: "UPSTREAM_INVALID_JSON", message: "The control plane API returned an unexpected response." } };
  }
  return { status: response.status, payload };
}
