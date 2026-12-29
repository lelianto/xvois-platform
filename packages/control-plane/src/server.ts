import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { XvoisError, isLoopbackHostname, redactText } from "@xvois/shared";
import { createGuardedFetchText, createTxtLookup } from "@xvois/trust";
import { ControlPlane } from "./control-plane.js";
import type { AuthContext, ConsentStatus, ControlPlaneOptions, RegisterHandlerInput, StartTaskInput } from "./types.js";

export interface ControlServerOptions extends ControlPlaneOptions {
  port?: number;
  host?: string;
  allowedOrigins?: string[];
}

export interface ControlServer {
  server: Server;
  controlPlane: ControlPlane;
  url: string;
  port: number;
  close(): Promise<void>;
}

const SECURITY_HEADERS = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
} as const;

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  if (response.headersSent) return;
  response.writeHead(status, { ...SECURITY_HEADERS, "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

function errorStatus(code: string): number {
  switch (code) {
    case "FORBIDDEN":
    case "FORBIDDEN_ORIGIN":
      return 403;
    case "UNAUTHORIZED":
      return 401;
    case "NOT_FOUND":
    case "CAPABILITY_NOT_FOUND":
    case "REGISTRY_NOT_FOUND":
      return 404;
    case "CONFLICT":
    case "STORE_CONFLICT":
    case "OUTCOME_UNVERIFIED":
      return 409;
    case "CONSENT_EXPIRED":
    case "QUOTE_EXPIRED":
      return 410;
    case "OFFER_INVALID":
    case "OFFER_STALE":
    case "OFFER_DUPLICATE_ID":
    case "QUOTE_INVALID":
    case "QUOTE_SIGNATURE_INVALID":
    case "QUOTE_OFFER_MISMATCH":
    case "QUOTE_TOTAL_MISMATCH":
    case "QUOTE_REQUEST_INVALID":
      return 400;
    case "QUOTE_OFFER_NOT_QUOTABLE":
    case "QUOTE_NOT_FIRM":
      return 422;
    case "INVALID_ARGUMENTS":
    case "VALIDATION_FAILED":
    case "INVALID_URL":
    case "BLOCKED_URL":
    case "DOMAIN_VERIFICATION_FAILED":
    case "OWNER_APPROVAL_INVALID":
    case "UNSUPPORTED_CAPABILITY":
    case "CONSENT_INVALID":
      return 400;
    case "ACTION_FAILED":
    case "ACTION_DENIED":
      return 422;
    case "RATE_LIMITED":
      return 429;
    case "PAYLOAD_TOO_LARGE":
      return 413;
    default:
      return 500;
  }
}

type BodyResult = { ok: true; value: unknown } | { ok: false; status: number; error: string; message: string };

async function readJsonBody(request: IncomingMessage, maxBytes: number): Promise<BodyResult> {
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
  if (size === 0) return { ok: false, status: 400, error: "INVALID_JSON", message: "Request body is empty." };
  try {
    return { ok: true, value: JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown };
  } catch {
    return { ok: false, status: 400, error: "INVALID_JSON", message: "Request body must be valid JSON." };
  }
}

function readBearer(request: IncomingMessage): string | undefined {
  const authorization = request.headers.authorization;
  if (typeof authorization === "string" && authorization.startsWith("Bearer ")) return authorization.slice(7).trim();
  const headerToken = request.headers["x-xvois-token"];
  if (typeof headerToken === "string") return headerToken.trim();
  return undefined;
}

function isAllowedOrigin(request: IncomingMessage, allowedOrigins: readonly string[]): boolean {
  const origin = request.headers.origin;
  if (origin === undefined) return true;
  if (typeof origin !== "string") return false;
  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    return false;
  }
  if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") return false;
  if (allowedOrigins.includes(originUrl.origin)) return true;
  const host = request.headers.host;
  if (host && originUrl.origin === `${originUrl.protocol}//${host}`) return true;
  return isLoopbackHostname(originUrl.hostname);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeSegments(pathname: string): string[] | undefined {
  try {
    return pathname
      .split("/")
      .filter(Boolean)
      .map((segment) => decodeURIComponent(segment));
  } catch {
    return undefined;
  }
}

function listen(server: Server, port: number, host: string): Promise<number> {
  return new Promise<number>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, host, () => {
      const address = server.address();
      resolveListen(typeof address === "object" && address ? address.port : port);
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise<void>((resolveClose, rejectClose) => {
    server.close((error) => (error ? rejectClose(error) : resolveClose()));
  });
}

/**
 * Local HTTP API for the control plane: bundles, domain verification, owner
 * handler registry, policies, durable task workflows, consent decisions, and
 * audit. Each /api route requires a workspace bearer token: owner endpoints
 * reject agent tokens with 403, consent decisions require the owner role.
 */
export async function startControlServer(options: ControlServerOptions): Promise<ControlServer> {
  const bindHost = options.host ?? "127.0.0.1";
  const controlPlane = new ControlPlane({
    dataDir: options.dataDir,
    ...(options.now ? { now: options.now } : {}),
    fetchText: options.fetchText ?? createGuardedFetchText({ allowLoopback: options.allowLoopback ?? false }),
    lookupTxt: options.lookupTxt ?? createTxtLookup(),
    ...(options.domainToken ? { domainToken: options.domainToken } : {}),
    ...(options.handlerTransport ? { handlerTransport: options.handlerTransport } : {}),
    ...(options.allowLoopback !== undefined ? { allowLoopback: options.allowLoopback } : {}),
    ...(options.env ? { env: options.env } : {}),
    ...(options.handlerTimeoutMs !== undefined ? { handlerTimeoutMs: options.handlerTimeoutMs } : {}),
  });
  const allowedOrigins = options.allowedOrigins ?? [];

  async function route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
    const segments = decodeSegments(requestUrl.pathname);
    if (!segments) {
      sendJson(response, 400, { error: "INVALID_URL", message: "Malformed request path." });
      return;
    }
    const method = request.method ?? "GET";
    if (method === "GET" && segments.length === 1 && segments[0] === "health") {
      sendJson(response, 200, { ok: true, service: "xvois-control-plane", time: new Date().toISOString() });
      return;
    }
    if (segments[0] !== "api") {
      sendJson(response, 404, { error: "NOT_FOUND", message: "Unknown route." });
      return;
    }
    if (!isAllowedOrigin(request, allowedOrigins)) {
      sendJson(response, 403, { error: "FORBIDDEN_ORIGIN", message: "Cross-origin API requests are not allowed." });
      return;
    }
    const token = readBearer(request);
    const auth: AuthContext | undefined = token ? controlPlane.authenticate(token) : undefined;
    if (!auth) {
      response.setHeader("www-authenticate", "Bearer");
      sendJson(response, 401, { error: "UNAUTHORIZED", message: "A valid workspace bearer token is required." });
      return;
    }

    const [, resource, id, action] = segments;
    const body = async (maxBytes = 64_000): Promise<Record<string, unknown> | undefined> => {
      const parsed = await readJsonBody(request, maxBytes);
      if (!parsed.ok) {
        sendJson(response, parsed.status, { error: parsed.error, message: parsed.message });
        return undefined;
      }
      if (!isRecord(parsed.value)) {
        sendJson(response, 400, { error: "INVALID_ARGUMENTS", message: "Request body must be a JSON object." });
        return undefined;
      }
      return parsed.value;
    };

    if (resource === "actions" && id === undefined) {
      if (method !== "GET") return methodNotAllowed(response);
      sendJson(response, 200, { actions: controlPlane.listActions(auth) });
      return;
    }
    if (resource === "bundles" && id === undefined) {
      if (method === "GET") {
        sendJson(response, 200, { bundles: controlPlane.listBundles(auth) });
        return;
      }
      if (method === "POST") {
        const payload = await body(5_000_000);
        if (!payload) return;
        const installed = controlPlane.installBundle(auth, payload.files);
        sendJson(response, 200, installed);
        return;
      }
      return methodNotAllowed(response);
    }
    if (resource === "domains") {
      if (id === undefined && method === "GET") {
        sendJson(response, 200, { domains: controlPlane.listDomains(auth) });
        return;
      }
      if (id === "challenge" && action === undefined && method === "POST") {
        const payload = await body();
        if (!payload) return;
        sendJson(response, 200, controlPlane.domainChallenge(auth, payload.siteUrl as string));
        return;
      }
      if (id === "verify" && action === undefined && method === "POST") {
        const payload = await body();
        if (!payload) return;
        const record = await controlPlane.verifyDomain(auth, {
          siteUrl: payload.siteUrl as string,
          ...(payload.token !== undefined ? { token: payload.token as string } : {}),
          ...(payload.method !== undefined ? { method: payload.method as "well-known" | "dns-txt" } : {}),
        });
        sendJson(response, 200, record);
        return;
      }
      return methodNotAllowed(response);
    }
    if (resource === "handlers" && id === undefined) {
      if (method === "GET") {
        sendJson(response, 200, { handlers: controlPlane.listHandlers(auth) });
        return;
      }
      if (method === "POST") {
        const payload = await body();
        if (!payload) return;
        const handler = controlPlane.registerHandler(auth, payload as unknown as RegisterHandlerInput);
        sendJson(response, 200, handler);
        return;
      }
      return methodNotAllowed(response);
    }
    if (resource === "policies" && id !== undefined && action === undefined) {
      if (method === "PUT") {
        const payload = await body();
        if (!payload) return;
        const policy = controlPlane.setPolicy(auth, id, payload);
        sendJson(response, 200, { capabilityId: id, policy });
        return;
      }
      return methodNotAllowed(response);
    }
    if (resource === "tasks") {
      if (id === undefined) {
        if (method === "GET") {
          sendJson(response, 200, { tasks: controlPlane.listTasks(auth) });
          return;
        }
        if (method === "POST") {
          const payload = await body();
          if (!payload) return;
          const task = await controlPlane.startTask(auth, payload as unknown as StartTaskInput);
          sendJson(response, 200, task);
          return;
        }
        return methodNotAllowed(response);
      }
      if (action === undefined && method === "GET") {
        sendJson(response, 200, controlPlane.getTask(auth, id));
        return;
      }
      if (action === "cancel" && method === "POST") {
        sendJson(response, 200, controlPlane.cancelTask(auth, id));
        return;
      }
      return methodNotAllowed(response);
    }
    if (resource === "consents") {
      if (id === undefined && method === "GET") {
        const status = requestUrl.searchParams.get("status") ?? undefined;
        const consents = controlPlane.listConsents(auth, status as ConsentStatus | undefined);
        sendJson(response, 200, { consents });
        return;
      }
      if (id !== undefined && action === undefined && method === "GET") {
        sendJson(response, 200, controlPlane.getConsent(auth, id));
        return;
      }
      if (id !== undefined && (action === "approve" || action === "deny") && method === "POST") {
        const payload = await body();
        if (!payload) return;
        // `actor` is the older name. Both are claims; the recorded actor comes from the bearer token.
        const claim = payload.onBehalfOf ?? payload.actor;
        const task = await controlPlane.decideConsent(auth, id, action, typeof claim === "string" ? claim : undefined);
        sendJson(response, 200, task);
        return;
      }
      return methodNotAllowed(response);
    }
    if (resource === "quotes") {
      if (id === undefined) {
        if (method !== "POST") return methodNotAllowed(response);
        const payload = await body();
        if (!payload) return;
        const quote = await controlPlane.issueQuote(auth, payload);
        sendJson(response, 200, quote);
        return;
      }
      if (action === undefined && method === "GET") {
        sendJson(response, 200, controlPlane.getQuote(auth, id));
        return;
      }
      return methodNotAllowed(response);
    }
    if (resource === "signing-keys" && id === undefined) {
      if (method !== "GET") return methodNotAllowed(response);
      sendJson(response, 200, { keys: controlPlane.listSigningKeys(auth) });
      return;
    }
    if (resource === "audit" && id === undefined && method === "GET") {
      const rawLimit = requestUrl.searchParams.get("limit");
      const limit = rawLimit === null ? 100 : Number(rawLimit);
      sendJson(response, 200, { audit: controlPlane.listAudit(auth, Number.isFinite(limit) ? limit : 100) });
      return;
    }
    sendJson(response, 404, { error: "NOT_FOUND", message: "Unknown route." });
  }

  function methodNotAllowed(response: ServerResponse): void {
    sendJson(response, 405, { error: "METHOD_NOT_ALLOWED", message: "Method is not allowed for this route." });
  }

  const server = createServer((request, response) => {
    void (async () => {
      try {
        await route(request, response);
      } catch (error) {
        if (error instanceof XvoisError) {
          sendJson(response, errorStatus(error.code), { error: error.code, message: redactText(error.message) });
        } else {
          sendJson(response, 500, {
            error: "INTERNAL_ERROR",
            message: redactText(error instanceof Error ? error.message : "Internal error."),
          });
        }
      }
    })();
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 30_000;

  const port = await listen(server, options.port ?? 4174, bindHost);
  const displayHost = bindHost === "0.0.0.0" || bindHost === "::" ? "127.0.0.1" : bindHost;
  const urlHost = displayHost.includes(":") && !displayHost.startsWith("[") ? `[${displayHost}]` : displayHost;
  return {
    server,
    controlPlane,
    port,
    url: `http://${urlHost}:${port}`,
    close: () => close(server),
  };
}
