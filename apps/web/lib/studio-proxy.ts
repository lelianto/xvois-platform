export interface ProxyFetchResponse {
  status: number;
  json(): Promise<unknown>;
}

export interface ProxyFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

export type ProxyFetchImpl = (url: string, init?: ProxyFetchInit) => Promise<ProxyFetchResponse>;

export interface ForwardCompileRequestOptions {
  bodyText: string;
  studioUrl: string;
  fetchImpl?: ProxyFetchImpl;
}

export interface StudioProxyResult {
  status: number;
  payload: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function defaultFetch(url: string, init?: ProxyFetchInit): Promise<ProxyFetchResponse> {
  return globalThis.fetch(url, init) as unknown as Promise<ProxyFetchResponse>;
}

/**
 * Forwards a browser compile request to the local XVOIS Studio API. Runs server-side so the
 * Studio same-origin checks never see a cross-origin browser request, and the optional
 * Studio access token is attached as a bearer header without being forwarded in the body.
 */
export async function forwardCompileRequest(options: ForwardCompileRequestOptions): Promise<StudioProxyResult> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(options.bodyText) as unknown;
  } catch {
    return { status: 400, payload: { error: "INVALID_JSON", message: "Request body must be valid JSON." } };
  }
  if (!isRecord(parsed)) {
    return { status: 400, payload: { error: "INVALID_ARGUMENTS", message: "Request body must be a JSON object." } };
  }
  const rawUrl = parsed.url;
  if (typeof rawUrl !== "string" || !rawUrl.trim()) {
    return { status: 400, payload: { error: "INVALID_ARGUMENTS", message: "A website URL is required." } };
  }
  const url = rawUrl.trim();
  if (url.length > 2048) {
    return { status: 400, payload: { error: "INVALID_ARGUMENTS", message: "Website URL is too long." } };
  }
  const rawToken = parsed.token;
  if (rawToken !== undefined && typeof rawToken !== "string") {
    return { status: 400, payload: { error: "INVALID_ARGUMENTS", message: "Access token must be a string." } };
  }
  const token = typeof rawToken === "string" ? rawToken.trim() : "";

  let endpoint: URL;
  try {
    endpoint = new URL("/api/compile", options.studioUrl);
    if (endpoint.protocol !== "http:" && endpoint.protocol !== "https:") throw new Error("unsupported protocol");
  } catch {
    return { status: 500, payload: { error: "CONFIG_ERROR", message: "XVOIS_STUDIO_URL must be a valid http(s) URL." } };
  }

  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;

  let response: ProxyFetchResponse;
  try {
    response = await (options.fetchImpl ?? defaultFetch)(endpoint.toString(), {
      method: "POST",
      headers,
      body: JSON.stringify({ url }),
    });
  } catch {
    return {
      status: 502,
      payload: {
        error: "STUDIO_UNAVAILABLE",
        message: "Could not reach the local XVOIS Studio API. Start it with: npm run xvois -- studio",
      },
    };
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return {
      status: 502,
      payload: { error: "UPSTREAM_INVALID_JSON", message: "The Studio API returned invalid JSON." },
    };
  }
  if (!isRecord(payload)) {
    return {
      status: 502,
      payload: { error: "UPSTREAM_INVALID_JSON", message: "The Studio API returned an unexpected response." },
    };
  }
  return { status: response.status, payload };
}
