// Checks an XVOIS consent token in your own action handler. No dependencies: copy this file into your project.
// Guide: docs/architecture/consent-tokens.md
import { createHash, createPublicKey, verify } from "node:crypto";

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value === null || typeof value !== "object") return value;
  const sorted = {};
  for (const key of Object.keys(value).sort()) if (value[key] !== undefined) sorted[key] = canonical(value[key]);
  return sorted;
}

/** Hash of the action arguments, as used in the token. */
export function hashArguments(args) {
  return createHash("sha256").update(JSON.stringify(canonical(args ?? null)), "utf8").digest("hex");
}

/**
 * @param {string | undefined} token the `x-xvois-consent` request header
 * @param {object} options
 * @param {string} options.publicKey the control plane's key, copied once from `GET /api/signing-keys` and pinned in your config
 * @param {string} options.url the exact handler URL that you registered
 * @param {string} options.method the HTTP method of this request
 * @param {string | undefined} options.idempotencyKey the `idempotency-key` request header
 * @param {object} options.body the parsed JSON request body
 * @returns the token content. Throws when anything does not match: answer 403 and do nothing.
 */
export function verifyConsent(token, { publicKey, url, method, idempotencyKey, body, now = Date.now(), clockSkewMs = 60_000 }) {
  const parts = typeof token === "string" ? token.split(".") : [];
  if (parts.length !== 2) throw new Error("The consent token is missing or malformed.");
  const [payload, signature] = parts.map((part) => Buffer.from(part, "base64url"));
  const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: publicKey }, format: "jwk" });
  if (!verify(null, payload, key, signature)) throw new Error("The consent signature is wrong.");

  const claims = JSON.parse(payload.toString("utf8"));
  const expected = {
    typ: "xvois-action-consent",
    url,
    method,
    idempotencyKey,
    capabilityId: body.capabilityId,
    taskId: body.taskId,
    stepIndex: body.stepIndex,
    argsHash: hashArguments(body.arguments),
  };
  for (const [name, value] of Object.entries(expected)) {
    if (value === undefined || claims[name] !== value) throw new Error(`The consent does not cover this request: ${name}.`);
  }
  if (!(Date.parse(claims.issuedAt) <= now + clockSkewMs)) throw new Error("The consent is from the future.");
  if (!(Date.parse(claims.expiresAt) > now - clockSkewMs)) throw new Error("The consent has expired.");
  return claims;
}
