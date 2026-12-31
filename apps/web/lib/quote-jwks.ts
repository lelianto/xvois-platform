import { isRecord } from "./agent/network";

export const SELLER_JWKS_PATH = "/.well-known/jwks.json";
export const sellerJwksUrl = (domain: string) => `https://${domain}${SELLER_JWKS_PATH}`;
export const legacySellerKeyUrl = (domain: string) => `https://${domain}/.well-known/xvois-keys.json`;
export const delegatedJwksPath = (domain: string) => `/agents/${encodeURIComponent(domain)}/jwks.json`;

export function quoteJwks(kid: string, x: string) {
  return { keys: [{ kid, kty: "OKP", crv: "Ed25519", x, use: "sig" }] };
}

/** Convert the active quote keys from the previous seller-owned discovery file. */
export function legacySellerJwks(file: unknown, domain: string) {
  if (!isRecord(file) || file.domain !== domain || !Array.isArray(file.keys)) return { keys: [] };
  return {
    keys: file.keys.flatMap((key: unknown) =>
      isRecord(key) &&
      typeof key.keyId === "string" &&
      typeof key.publicKey === "string" &&
      key.alg === "ed25519" &&
      key.status === "active" &&
      Array.isArray(key.use) &&
      key.use.includes("quote")
        ? quoteJwks(key.keyId, key.publicKey).keys
        : [],
    ),
  };
}

/** The caller resolves the key set from the trusted seller origin or the delegated endpoint. */
export function findQuotePublicKey(jwks: unknown, keyId: string): string | undefined {
  if (!isRecord(jwks) || !Array.isArray(jwks.keys)) return undefined;
  const matching = jwks.keys.filter((key): key is Record<string, unknown> => isRecord(key) && key.kid === keyId);
  if (matching.length !== 1) return undefined;
  const [key] = matching;
  if (key.kty !== "OKP" || key.crv !== "Ed25519" || "d" in key) return undefined;
  if (key.use !== undefined && key.use !== "sig") return undefined;
  if (key.alg !== undefined && key.alg !== "EdDSA" && key.alg !== "Ed25519") return undefined;
  if (key.key_ops !== undefined && (!Array.isArray(key.key_ops) || key.key_ops.length !== 1 || key.key_ops[0] !== "verify"))
    return undefined;
  // A canonical unpadded base64url encoding of exactly 32 bytes.
  return typeof key.x === "string" && /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(key.x) ? key.x : undefined;
}
