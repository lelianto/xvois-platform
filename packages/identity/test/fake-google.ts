import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";

export interface FakeGoogle {
  /** The value for `XVOIS_GOOGLE_ISSUER`. */
  issuer: string;
  /** Who presses "Continue". Change it before a sign-in. */
  person: { sub: string; email: string; email_verified: boolean; hd?: string; name?: string };
  /** The person presses "Cancel" instead. */
  cancel: boolean;
  /** Changes the claims, or replaces the token, to play an attacker. */
  claims: (claims: JWTPayload) => JWTPayload;
  token: (token: string) => string | Promise<string>;
  /** The last form that XVOIS sent for a code. */
  lastExchange: Record<string, string> | undefined;
  close(): Promise<void>;
}

/** An OpenID provider for tests. It checks the client, the redirect address, the code and PKCE like the real one. */
export async function startFakeGoogle(options: { clientId: string; clientSecret: string; port?: number }): Promise<FakeGoogle> {
  const keys = await generateKeyPair("RS256", { extractable: true });
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  const codes = new Map<string, { nonce: string; challenge: string; redirectUri: string }>();

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", fake.issuer);
    const json = (body: unknown, status = 200) =>
      void response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (url.pathname === "/.well-known/openid-configuration") {
      return json({
        issuer: fake.issuer,
        authorization_endpoint: `${fake.issuer}/authorize`,
        token_endpoint: `${fake.issuer}/token`,
        jwks_uri: `${fake.issuer}/keys`,
      });
    }
    if (url.pathname === "/keys") return json({ keys: [jwk] });
    if (url.pathname === "/authorize") {
      const ask = Object.fromEntries(url.searchParams);
      const { redirect_uri: redirectUri = "", state = "", nonce = "", code_challenge: challenge = "" } = ask;
      const valid =
        ask.client_id === options.clientId &&
        ask.response_type === "code" &&
        ask.scope === "openid email profile" &&
        ask.code_challenge_method === "S256" &&
        state &&
        nonce;
      if (!valid) return json({ error: "invalid_request" }, 400);
      const back = new URL(redirectUri);
      back.searchParams.set("state", state);
      if (fake.cancel) back.searchParams.set("error", "access_denied");
      else {
        const code = randomBytes(16).toString("hex");
        codes.set(code, { nonce, challenge, redirectUri });
        back.searchParams.set("code", code);
      }
      return void response.writeHead(302, { location: back.href }).end();
    }
    if (url.pathname === "/token" && request.method === "POST") {
      const form = Object.fromEntries(new URLSearchParams(await readText(request)));
      fake.lastExchange = form;
      const known = codes.get(form.code ?? "");
      codes.delete(form.code ?? "");
      const proof = createHash("sha256")
        .update(form.code_verifier ?? "")
        .digest("base64url");
      const valid =
        known &&
        form.client_id === options.clientId &&
        form.client_secret === options.clientSecret &&
        form.grant_type === "authorization_code" &&
        form.redirect_uri === known.redirectUri &&
        proof === known.challenge;
      if (!valid) return json({ error: "invalid_grant" }, 400);
      const at = Math.floor(Date.now() / 1000);
      const claims = fake.claims({
        iss: fake.issuer,
        aud: options.clientId,
        iat: at,
        exp: at + 3600,
        nonce: known.nonce,
        ...fake.person,
      });
      const token = await new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "k1" }).sign(keys.privateKey);
      return json({ id_token: await fake.token(token), access_token: "unused", token_type: "Bearer" });
    }
    return json({ error: "not_found" }, 404);
  });
  await new Promise<void>((done) => server.listen(options.port ?? 0, "127.0.0.1", done));

  const fake: FakeGoogle = {
    issuer: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    person: { sub: "google-ana", email: "ana@gmail.com", email_verified: true, name: "Ana" },
    cancel: false,
    claims: (claims) => claims,
    token: (token) => token,
    lastExchange: undefined,
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
  return fake;
}

async function readText(request: IncomingMessage): Promise<string> {
  let text = "";
  for await (const chunk of request) text += String(chunk);
  return text;
}
