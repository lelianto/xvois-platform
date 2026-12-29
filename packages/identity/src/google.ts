import { createHash } from "node:crypto";
import { XvoisError } from "@xvois/shared";
import { createRemoteJWKSet, errors, type JWTPayload, jwtVerify } from "jose";
import { z } from "zod";
import type { GoogleProfile } from "./accounts.js";
import { normalizeEmail, randomToken, sameText } from "./accounts-keys.js";
import type { Flows } from "./sessions-flows.js";
import { isLoopbackUrl, localPath, refuseDevelopmentAid } from "./sessions-web.js";

const GOOGLE = "https://accounts.google.com";
export const GOOGLE_CALLBACK_PATH = "/api/auth/google/callback";
export const GOOGLE_FLOW_MS = 10 * 60_000;
const TIMEOUT_MS = 8_000;
const METADATA_MS = 24 * 3_600_000;
const FLOW = "google";

export type GoogleProblem = "GOOGLE_CANCELLED" | "GOOGLE_FAILED";

export interface GoogleResult {
  profile: GoogleProfile;
  /** Google once saw that this person can read mail for the address. Only that makes it worth asking for a code. */
  emailVerified: boolean;
  /** A checked path of this site. */
  next?: string;
}

export interface GoogleSignIn {
  /** Returns the address to send the browser to, and the value for its cookie. */
  start(next?: string | null): Promise<{ url: string; token: string }>;
  /**
   * Checks what Google sent back. Throws with `details.problem` and, when known, `details.next`. Google's tokens are used
   * for this check only and are not kept.
   */
  finish(input: { params: URLSearchParams; token: string | undefined }): Promise<GoogleResult>;
}

type FlowData = { nonce: string; verifier: string; next?: string };

const metadataSchema = z.object({
  issuer: z.string(),
  authorization_endpoint: z.url(),
  token_endpoint: z.url(),
  jwks_uri: z.url(),
});
interface Provider {
  authorizeUrl: string;
  tokenUrl: string;
  keys: ReturnType<typeof createRemoteJWKSet>;
  readAt: number;
}

export interface GoogleOptions {
  clientId: string;
  clientSecret: string;
  publicUrl: string;
  flows: Flows;
  issuer?: string;
  now?: () => number;
}

export function createGoogle(options: GoogleOptions): GoogleSignIn {
  const { clientId, clientSecret, publicUrl, flows, issuer = GOOGLE } = options;
  const now = options.now ?? Date.now;
  const redirectUri = `${new URL(publicUrl).origin}${GOOGLE_CALLBACK_PATH}`;
  // Google documents both forms of its own name.
  const issuers = issuer === GOOGLE ? [GOOGLE, "accounts.google.com"] : [issuer];
  let known: Provider | undefined;

  async function provider(): Promise<Provider> {
    if (known && now() - known.readAt < METADATA_MS) return known;
    const metadata = metadataSchema.parse(await readJson(await request(`${issuer}/.well-known/openid-configuration`)));
    const urls = [metadata.authorization_endpoint, metadata.token_endpoint, metadata.jwks_uri];
    const secure = urls.every((url) => url.startsWith("https://") || (isLoopbackUrl(issuer) && isLoopbackUrl(url)));
    if (metadata.issuer !== issuer || !secure) throw failed("metadata");
    known = {
      authorizeUrl: metadata.authorization_endpoint,
      tokenUrl: metadata.token_endpoint,
      keys: createRemoteJWKSet(new URL(metadata.jwks_uri), { timeoutDuration: TIMEOUT_MS }),
      readAt: now(),
    };
    return known;
  }

  async function exchange(code: string, verifier: string): Promise<JWTPayload> {
    const { tokenUrl, keys } = await provider();
    const response = await request(tokenUrl, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: clientId,
        client_secret: clientSecret,
        code,
        code_verifier: verifier,
        redirect_uri: redirectUri,
      }),
    });
    const idToken = ((await readJson(response)) as { id_token?: unknown }).id_token;
    if (typeof idToken !== "string") throw failed("no id token");
    const { payload } = await jwtVerify(idToken, keys, {
      issuer: issuers,
      audience: clientId,
      algorithms: ["RS256"],
      requiredClaims: ["sub", "iat", "exp", "nonce", "email"],
      clockTolerance: 30,
      currentDate: new Date(now()),
    });
    const parties = Array.isArray(payload.aud) ? payload.aud.length : 1;
    if ((payload.azp !== undefined || parties > 1) && payload.azp !== clientId) throw failed("made for another app");
    return payload;
  }

  return {
    async start(next) {
      const { authorizeUrl } = await provider().catch((caught: unknown) => {
        throw failed(reasonOf(caught));
      });
      const [state, nonce, verifier] = [randomToken(), randomToken(), randomToken()];
      const path = localPath(next, publicUrl);
      const data: FlowData = { nonce, verifier, ...(path ? { next: path } : {}) };
      const token = await flows.start(FLOW, data, { ttlMs: GOOGLE_FLOW_MS, extra: state });
      const url = new URL(authorizeUrl);
      const query = {
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: "openid email profile",
        state,
        nonce,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
        prompt: "select_account",
      };
      for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
      return { url: url.href, token };
    },

    async finish({ params, token }) {
      // The state is half of the key, so an answer finds its start only in the browser that has the cookie of that start.
      const flow = await flows.take<FlowData>(FLOW, token, params.get("state") ?? "");
      if (!flow) throw failed("no sign-in was started in this browser", { started: false });
      const next = flow.next ? { next: flow.next } : {};
      const error = params.get("error");
      if (error === "access_denied") {
        throw new XvoisError("ACTION_FAILED", "The sign-in with Google was cancelled.", { problem: "GOOGLE_CANCELLED", ...next });
      }
      const answeredBy = params.get("iss");
      const code = params.get("code");
      if (error || !code || (answeredBy !== null && !issuers.includes(answeredBy))) throw failed("the answer has no code", next);
      try {
        const claims = await exchange(code, flow.verifier);
        if (typeof claims.nonce !== "string" || !sameText(claims.nonce, flow.nonce)) throw failed("made for another sign-in");
        const email = normalizeEmail(typeof claims.email === "string" ? claims.email : "");
        const emailVerified = claims.email_verified === true;
        const hosted = typeof claims.hd === "string" && claims.hd !== "";
        return {
          profile: {
            subject: String(claims.sub),
            email,
            authoritative: emailVerified && (hosted || email.endsWith("@gmail.com")),
            ...(typeof claims.name === "string" ? { name: claims.name } : {}),
          },
          emailVerified,
          ...next,
        };
      } catch (caught) {
        throw failed(reasonOf(caught), next);
      }
    },
  };
}

/** Undefined without a client, so the page does not offer Google. The client must be the one of XVOIS itself. */
export function createGoogleFromEnv(
  env: Record<string, string | undefined>,
  publicUrl: string,
  options: { flows: Flows; now?: () => number },
): GoogleSignIn | undefined {
  const issuer = env.XVOIS_GOOGLE_ISSUER?.trim().replace(/\/+$/, "") || GOOGLE;
  if (issuer !== GOOGLE) refuseDevelopmentAid("XVOIS_GOOGLE_ISSUER", env, publicUrl);
  const clientId = env.XVOIS_GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.XVOIS_GOOGLE_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? createGoogle({ clientId, clientSecret, publicUrl, issuer, ...options }) : undefined;
}

const request = (url: string, init: RequestInit = {}) =>
  fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });

async function readJson(response: Response): Promise<unknown> {
  if (!response.ok) throw failed(`status ${response.status}`);
  return response.json();
}

const failed = (reason: string, details: Record<string, unknown> = {}) =>
  new XvoisError("ACTION_FAILED", `The sign-in with Google did not work: ${reason}.`, { problem: "GOOGLE_FAILED", reason, ...details });

/** For the log. Errors of the libraries can repeat claims, so only their codes are kept. */
function reasonOf(error: unknown): string {
  if (error instanceof XvoisError) return typeof error.details.reason === "string" ? error.details.reason : error.code;
  if (error instanceof errors.JOSEError) return error.code;
  return error instanceof Error ? error.name : "unknown";
}
