import { type FetchLike, guardedRequest, isLoopbackHostname, type UrlPolicyOptions, XvoisError } from "@xvois/shared";
import { z } from "zod";
import { OAuthError } from "./errors.js";

/** The size that the specification recommends. */
const MAX_DOCUMENT_BYTES = 5_120;
const MAX_ID_LENGTH = 500;
const MAX_NAME_LENGTH = 60;
const MAX_CACHED = 500;
const DEFAULT_CACHE_SECONDS = 300;
const MAX_CACHE_SECONDS = 86_400;

export interface OAuthClient {
  /** The address of its document. */
  id: string;
  /** What the client calls itself. Nobody checked it. */
  name: string;
  /** Who really asks. */
  host: string;
  uri?: string;
  redirectUris: string[];
  /** The client keeps refresh tokens. */
  refresh: boolean;
}

export interface ClientDocumentsOptions extends Pick<UrlPolicyOptions, "resolver"> {
  /** The address of XVOIS. A client cannot have an id there. */
  publicUrl: string;
  /** Accepts a client on this computer, also over http. For tests only. */
  allowLocal?: boolean;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
  now?: () => number;
}

const documentShape = z.object({
  client_id: z.string(),
  client_name: z.string().max(1_000),
  client_uri: z.string().max(2_000).optional(),
  redirect_uris: z.array(z.string().max(2_000)).min(1).max(50),
  grant_types: z.array(z.string()).default(["authorization_code"]),
  response_types: z.array(z.string()).default(["code"]),
  token_endpoint_auth_method: z.string().optional(),
  token_endpoint_auth_methods_supported: z.array(z.string()).optional(),
  client_secret: z.never().optional(),
  client_secret_expires_at: z.never().optional(),
});

/** Client ID Metadata Documents: a client is known by the https address of a JSON document about itself. */
export class ClientDocuments {
  private readonly cache = new Map<string, { client: OAuthClient; until: number }>();
  private readonly now: () => number;

  constructor(private readonly options: ClientDocumentsOptions) {
    this.now = options.now ?? Date.now;
  }

  /** Throws `invalid_client`. The message never says what happened on the network, so nobody can probe with it. */
  async load(id: string): Promise<OAuthClient> {
    const url = this.checkId(id);
    const known = this.cache.get(id);
    if (known && known.until > this.now()) return known.client;
    this.cache.delete(id);
    let response: Awaited<ReturnType<typeof guardedRequest>>;
    try {
      response = await guardedRequest(id, {
        headers: { accept: "application/json" },
        maxBytes: MAX_DOCUMENT_BYTES,
        timeoutMs: this.options.timeoutMs ?? 5_000,
        allowLoopback: this.options.allowLocal === true,
        resolver: this.options.resolver,
        fetchImpl: this.options.fetchImpl,
        // Without `maxRedirects` a redirect comes back as it is, and fails here like every other status.
        checkResponse: ({ status, headers }) => {
          const type = headers.get("content-type")?.split(";")[0]?.trim() ?? "";
          if (status !== 200 || !/^application\/([\w.-]+\+)?json$/i.test(type)) throw new XvoisError("FETCH_FAILED", "Not a document.");
        },
      });
    } catch {
      throw new OAuthError("invalid_client", `The description of this assistant at ${url.host} could not be read.`);
    }
    const client = readDocument(id, url, response.text());
    const seconds = cacheSeconds(response.headers.get("cache-control"));
    if (seconds > 0) {
      const oldest = this.cache.size >= MAX_CACHED ? this.cache.keys().next().value : undefined;
      if (oldest !== undefined) this.cache.delete(oldest);
      this.cache.set(id, { client, until: this.now() + seconds * 1_000 });
    }
    return client;
  }

  private checkId(id: string): URL {
    const url = id.length <= MAX_ID_LENGTH && URL.canParse(id) ? new URL(id) : undefined;
    const local = this.options.allowLocal === true && url?.protocol === "http:" && isLoopbackHostname(url.hostname);
    const valid =
      url !== undefined &&
      (url.protocol === "https:" || local) &&
      // Also refuses dot segments, capital letters in the host, a standard port and spaces: one client has one id.
      url.href === id &&
      url.pathname !== "/" &&
      !url.username &&
      !url.password &&
      !id.includes("#") &&
      url.origin !== new URL(this.options.publicUrl).origin;
    if (!valid) throw new OAuthError("invalid_client", "The client_id is not the https address of a client document.");
    return url;
  }
}

function readDocument(id: string, url: URL, text: string): OAuthClient {
  const refuse = (reason: string) => new OAuthError("invalid_client", `The description of this assistant at ${url.host} ${reason}`);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw refuse("is not valid JSON.");
  }
  const { data } = documentShape.safeParse(json);
  if (!data) throw refuse("misses a field or has one that is not allowed.");
  if (data.client_id !== id) throw refuse("belongs to another client_id.");
  const name = showable(data.client_name);
  if (!name) throw refuse("has no name.");
  const methods = data.token_endpoint_auth_methods_supported ?? [data.token_endpoint_auth_method ?? "none"];
  if (!methods.includes("none")) throw refuse("asks for a way to sign in that XVOIS does not have. Use none, with PKCE.");
  if (!data.grant_types.includes("authorization_code") || !data.response_types.includes("code")) {
    throw refuse("does not use the authorization code.");
  }
  const uri = data.client_uri && URL.canParse(data.client_uri) ? new URL(data.client_uri) : undefined;
  return {
    id,
    name,
    host: url.host,
    ...(uri?.protocol === "https:" ? { uri: uri.href } : {}),
    redirectUris: data.redirect_uris,
    refresh: data.grant_types.includes("refresh_token"),
  };
}

/** Drops invisible characters and those that turn the direction of a text, so a name cannot hide or fake anything. */
export function showable(name: string): string {
  const clean = name.replace(/[\p{C}\p{Z}]+/gu, " ").trim();
  return [...clean].slice(0, MAX_NAME_LENGTH).join("").trim();
}

function cacheSeconds(header: string | null): number {
  if (header === null) return DEFAULT_CACHE_SECONDS;
  if (/\bno-(store|cache)\b/i.test(header)) return 0;
  const age = /\bmax-age="?(\d+)/i.exec(header)?.[1];
  return age === undefined ? DEFAULT_CACHE_SECONDS : Math.min(Number(age), MAX_CACHE_SECONDS);
}

const LOOPBACK = /^(http:\/\/(?:127\.0\.0\.1|\[::1\]|localhost))(?::\d{1,5})?(\/.*)?$/;
const ANSWER_FIELDS = ["code", "state", "iss", "error", "error_description", "error_uri"];

function isUsableRedirect(uri: string): boolean {
  if (!/^[\x21-\x7e]+$/.test(uri) || /[\\#]/.test(uri) || !URL.canParse(uri)) return false;
  const url = new URL(uri);
  if (url.username || url.password || ANSWER_FIELDS.some((field) => url.searchParams.has(field))) return false;
  return url.protocol === "https:" || LOOPBACK.test(uri);
}

/**
 * Compares the text as it is, without cleaning it up. Only the port may differ, and only for an address on the person's
 * own computer, because a program there takes any free port (RFC 8252).
 */
export function matchesRedirect(registered: readonly string[], requested: string): boolean {
  if (!isUsableRedirect(requested)) return false;
  const withoutPort = (uri: string) => {
    const [, host, rest = ""] = LOOPBACK.exec(uri) ?? [];
    return host && `${host}${rest}`;
  };
  const local = withoutPort(requested);
  return registered.some((uri) => uri === requested || (local !== undefined && withoutPort(uri) === local));
}
