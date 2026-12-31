import { createHash, createPrivateKey, createPublicKey, sign as cryptoSign, verify as cryptoVerify, KeyObject } from "node:crypto";
import { canonicalStringify } from "./canonical.js";

/**
 * Compact Ed25519 token: `base64url(canonicalStringify(payload)) + "." + base64url(signature)`.
 * The signature covers the canonical JSON bytes. Put a `typ` field in every payload and check it after
 * verification, so a token made for one purpose cannot be used for another.
 */
export interface CompactSigner {
  alg: "ed25519";
  keyId: string;
  sign(payload: object): Promise<string>;
}

export interface CompactKeySigner extends CompactSigner {
  /** Raw 32-byte public key as base64url, also used in the public JWK's x field. */
  publicKey: string;
  signSync(payload: object): string;
}

export type CompactVerification = { valid: true; reasons: []; payload: Record<string, unknown> } | { valid: false; reasons: string[] };

const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const MAX_TOKEN_LENGTH = 64_000;

/** Strict base64url: one value has exactly one accepted encoding, so a token cannot be rewritten and still verify. */
function decodeBase64Url(value: string): Buffer | undefined {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return undefined;
  const decoded = Buffer.from(value, "base64url");
  return decoded.toString("base64url") === value ? decoded : undefined;
}

function rawKey(value: string | Buffer): Buffer | undefined {
  const raw = typeof value === "string" ? decodeBase64Url(value.trim()) : value;
  return raw?.length === 32 ? raw : undefined;
}

function toPrivateKey(key: string | Buffer | KeyObject): KeyObject {
  let parsed: KeyObject;
  try {
    if (key instanceof KeyObject) {
      parsed = key;
    } else {
      const seed = rawKey(key);
      parsed = seed
        ? createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, seed]), format: "der", type: "pkcs8" })
        : createPrivateKey(typeof key === "string" ? key : key.toString("utf8"));
    }
  } catch {
    // The original error could describe the key material, so it is not passed on.
    throw new Error("The compact signing key could not be read.");
  }
  if (parsed.type !== "private" || parsed.asymmetricKeyType !== "ed25519") {
    throw new Error("The compact signing key must be an Ed25519 private key.");
  }
  return parsed;
}

function toPublicKey(key: string | Buffer | KeyObject): KeyObject | undefined {
  try {
    let parsed: KeyObject;
    if (key instanceof KeyObject) {
      parsed = key;
    } else {
      const raw = rawKey(key);
      parsed = raw
        ? createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: "der", type: "spki" })
        : createPublicKey(typeof key === "string" ? key : key.toString("utf8"));
    }
    return parsed.type === "public" && parsed.asymmetricKeyType === "ed25519" ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Creates an Ed25519 signer. `privateKey` is a raw 32-byte seed (base64url or Buffer), a PEM key, or a
 * KeyObject. Without a `keyId`, the id is derived from the public key.
 */
export function createCompactSigner(privateKey: string | Buffer | KeyObject, keyId?: string): CompactKeySigner {
  const key = toPrivateKey(privateKey);
  const publicKey = createPublicKey(key).export({ format: "der", type: "spki" }).subarray(-32).toString("base64url");
  const id = keyId ?? `ed25519-${createHash("sha256").update(publicKey, "utf8").digest("hex").slice(0, 12)}`;
  if (id.trim() === "") throw new Error("The compact signing keyId is required.");
  const signSync = (payload: object): string => {
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
      throw new Error("A compact token payload must be an object.");
    }
    const body = Buffer.from(canonicalStringify(payload), "utf8");
    return `${body.toString("base64url")}.${cryptoSign(null, body, key).toString("base64url")}`;
  };
  return { alg: "ed25519", keyId: id, publicKey, signSync, sign: async (payload) => signSync(payload) };
}

/** Checks a compact token against one trusted public key. Never take the key from the token itself. */
export function verifyCompact(token: unknown, publicKey: string | Buffer | KeyObject): CompactVerification {
  const fail = (reason: string): CompactVerification => ({ valid: false, reasons: [reason] });
  const key = toPublicKey(publicKey);
  if (!key) return fail("The public key is not a valid Ed25519 key.");
  if (typeof token !== "string" || token.length > MAX_TOKEN_LENGTH) return fail("The token is malformed.");
  const parts = token.split(".");
  const body = parts.length === 2 ? decodeBase64Url(parts[0] ?? "") : undefined;
  const signature = parts.length === 2 ? decodeBase64Url(parts[1] ?? "") : undefined;
  if (!body || !signature || signature.length !== 64) return fail("The token is malformed.");
  if (!cryptoVerify(null, body, key, signature)) return fail("The token signature is invalid.");
  try {
    const text = body.toString("utf8");
    const payload = JSON.parse(text) as unknown;
    if (typeof payload === "object" && payload !== null && !Array.isArray(payload) && canonicalStringify(payload) === text) {
      return { valid: true, reasons: [], payload: payload as Record<string, unknown> };
    }
  } catch {
    // Falls through to the same answer as any other unreadable payload.
  }
  return fail("The token payload is not a canonical JSON object.");
}
