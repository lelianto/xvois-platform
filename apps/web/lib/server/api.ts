import type { CurrentSession, SessionReader } from "@xvois/identity";
import { XvoisError, type XvoisErrorCode } from "@xvois/shared";
import type { z } from "zod";
import { readBody } from "./body";
import { clientAddress, createRateLimit } from "./rate-limit";
import { logError } from "./log";

/** Errors the person can act on. Any other error is a server problem and stays in the log. */
const STATUS: Partial<Record<XvoisErrorCode, number>> = {
  VALIDATION_FAILED: 400,
  INVALID_ARGUMENTS: 400,
  INVALID_URL: 400,
  BLOCKED_URL: 400,
  UNAUTHENTICATED: 401,
  STEP_UP_REQUIRED: 403,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  OWNER_APPROVAL_INVALID: 409,
  DOMAIN_VERIFICATION_FAILED: 422,
  BLOCKED_BY_ROBOTS: 422,
  BLOCKED_BY_WEBSITE: 422,
  FETCH_FAILED: 422,
  FETCH_TIMEOUT: 422,
  TOO_MANY_REDIRECTS: 422,
  RESPONSE_TOO_LARGE: 422,
  UNSUPPORTED_CONTENT_TYPE: 422,
  RATE_LIMITED: 429,
};
const HEADERS = { "Cache-Control": "no-store" };

export interface ApiOptions {
  /** The one origin that may change something, for example `https://xvois.com`. */
  publicUrl: string;
  sessions: SessionReader;
  onError?: (error: unknown) => void;
  now?: () => number;
  /** Requests per client per minute, for all routes of this api together. */
  perClient?: number;
}

interface RouteOptions<T> {
  /** Use `z.strictObject`. Without a schema the body is not read. */
  body?: z.ZodType<T>;
}

interface Input<T> {
  request: Request;
  body: T;
  /** The address of the caller, for limits only. */
  client: string;
}

/** A plain object becomes JSON. A `Response` is sent as it is, for redirects and cookies. */
type Result = Promise<object | Response>;

export interface Api {
  open<T = undefined>(options: RouteOptions<T>, work: (input: Input<T>) => Result): (request: Request) => Promise<Response>;
  signedIn<T = undefined>(
    options: RouteOptions<T>,
    work: (input: Input<T> & { session: CurrentSession }) => Result,
  ): (request: Request) => Promise<Response>;
}

export function refuse(
  code: XvoisErrorCode,
  message: string,
  status = STATUS[code] ?? 500,
  extra: { problem?: string; wait?: number } = {},
) {
  const headers = { ...HEADERS, ...(extra.wait ? { "Retry-After": String(extra.wait) } : {}) };
  return Response.json({ error: { code, message, ...(extra.problem ? { problem: extra.problem } : {}) } }, { status, headers });
}

/**
 * The guard of every route that the pages call: limit, origin, size, shape, session, and one form of error. Routes for
 * outside agents do not use it, because they have no origin and no session.
 */
export function createApi(options: ApiOptions): Api {
  const onError = options.onError ?? ((error: unknown) => logError("api request failed", error));
  const origin = new URL(options.publicUrl).origin;
  const limit = createRateLimit({ perClient: options.perClient ?? 120, total: 3_000, windowMs: 60_000, now: options.now });

  async function run<T>(request: Request, { body: schema }: RouteOptions<T>, work: (input: Input<T>) => Result): Promise<Response> {
    const client = clientAddress(request.headers);
    const wait = limit(client);
    if (wait > 0) return refuse("RATE_LIMITED", "Too many requests. Try again shortly.", 429, { wait });
    const changes = request.method !== "GET" && request.method !== "HEAD";
    // Browsers always send the origin with a change, so a missing one is not a page of ours.
    if (changes && request.headers.get("origin") !== origin) return refuse("FORBIDDEN", "This request did not come from XVOIS.");
    try {
      let body = undefined as T;
      if (schema) {
        if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? "")) {
          return refuse("VALIDATION_FAILED", "Send the request as application/json.", 415);
        }
        const text = await readBody(request);
        if (text === undefined) return refuse("VALIDATION_FAILED", "The request is too large.", 413);
        try {
          body = schema.parse(JSON.parse(text));
        } catch {
          return refuse("VALIDATION_FAILED", "The request does not have the expected fields.");
        }
      }
      const result = await work({ request, body, client });
      return result instanceof Response ? result : Response.json(result, { headers: HEADERS });
    } catch (error) {
      if (error instanceof XvoisError && STATUS[error.code]) {
        const { problem } = error.details;
        return refuse(error.code, error.message, undefined, typeof problem === "string" ? { problem } : {});
      }
      onError(error);
      return refuse("ACTION_FAILED", "Something went wrong. Try again later.", 500);
    }
  }

  return {
    open: (route, work) => (request) => run(request, route, work),
    signedIn: (route, work) => (request) =>
      run(request, route, async (input) => {
        const session = await options.sessions.read(request);
        if (!session) throw new XvoisError("UNAUTHENTICATED", "Sign in to continue.");
        return work({ ...input, session });
      }),
  };
}
