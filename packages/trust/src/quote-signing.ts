import { createHash, createHmac, sign as cryptoSign, type KeyObject } from "node:crypto";
import { canonicalStringify } from "./consent.js";
import { quoteSchema, verifyQuoteSignature, type Quote, type QuoteTotals } from "./quotes.js";

export interface QuoteSigner {
  alg: "hmac-sha256" | "ed25519";
  keyId: string;
  sign(canonicalPayload: string): Promise<string>;
}

export function quoteHmacKeyId(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex").slice(0, 12);
}

/** Local-only HMAC signer. Third parties cannot verify it until asymmetric keys are published. */
export function createHmacQuoteSigner(secret: string, keyId?: string): QuoteSigner {
  if (typeof secret !== "string" || secret.trim() === "") {
    throw new Error("Quote signing secret is required.");
  }
  return {
    alg: "hmac-sha256",
    keyId: keyId ?? quoteHmacKeyId(secret),
    async sign(canonicalPayload: string): Promise<string> {
      return createHmac("sha256", secret).update(canonicalPayload, "utf8").digest("base64url");
    },
  };
}

/** Ed25519 signer whose public key can be published in an agent card for third-party verification. */
export function createEd25519QuoteSigner(privateKey: string | Buffer | KeyObject, keyId = "ed25519"): QuoteSigner {
  if (typeof keyId !== "string" || keyId.trim() === "") {
    throw new Error("Quote signing keyId is required.");
  }
  return {
    alg: "ed25519",
    keyId,
    async sign(canonicalPayload: string): Promise<string> {
      return cryptoSign(null, Buffer.from(canonicalPayload, "utf8"), privateKey).toString("base64url");
    },
  };
}

/** Signs a quote and names the signing key as its issuer. */
export async function signQuote(quote: Omit<Quote, "signature"> | Quote, signer: QuoteSigner): Promise<Quote> {
  const { signature: _old, ...content } = quote as Quote;
  const unsigned = { ...content, issuer: { ...content.issuer, keyId: signer.keyId } };
  const payload = canonicalStringify(unsigned);
  const value = await signer.sign(payload);
  return quoteSchema.parse({
    ...unsigned,
    signature: { alg: signer.alg, keyId: signer.keyId, value },
  });
}

export function signQuoteWithSecret(quote: Omit<Quote, "signature"> | Quote, secret: string, keyId?: string): Promise<Quote> {
  return signQuote(quote, createHmacQuoteSigner(secret, keyId));
}

export interface QuoteExpectedBindings {
  offerId?: string;
  revision?: number;
  fingerprint?: string;
  domain?: string;
  requestHash?: string;
  totals?: Partial<QuoteTotals> | QuoteTotals;
  offer?: { id?: string; revision?: number; fingerprint?: string };
  merchant?: { domain?: string };
  request?: { hash?: string };
}

export interface QuoteVerificationOptions {
  now?: string | Date;
  /** Public key for ed25519, or the HMAC secret. Prefer `publicKey` for a key that is public. */
  publicKeyOrSecret?: string | Buffer | KeyObject;
  /** Local HMAC secret. Only an HMAC signature passes with it. */
  secret?: string;
  /** Ed25519 public key: PEM, key object, or raw base64url. Only an Ed25519 signature passes with it. */
  publicKey?: string | Buffer | KeyObject;
  expected?: QuoteExpectedBindings;
}

export interface QuoteVerificationResult {
  valid: boolean;
  reasons: string[];
  quote?: Quote;
}

function parseToken(input: unknown): unknown {
  if (typeof input !== "string") return input;
  const trimmed = input.trim();
  if (!trimmed) throw new Error("Quote token is empty.");
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    const decoded = Buffer.from(trimmed, "base64url").toString("utf8");
    return JSON.parse(decoded) as unknown;
  }
}

function expectedTotalsMatch(actual: QuoteTotals, expected: Partial<QuoteTotals> | QuoteTotals): boolean {
  if (typeof expected !== "object" || expected === null || Array.isArray(expected)) return false;
  for (const [key, value] of Object.entries(expected)) {
    if (value === undefined) continue;
    if (canonicalStringify((actual as unknown as Record<string, unknown>)[key]) !== canonicalStringify(value)) {
      return false;
    }
  }
  return true;
}

/**
 * Verifies a signed quote. Checks the signature first, then expiry, then every expected binding.
 * A failed check never returns a quote object.
 */
export function verifyQuote(tokenOrObject: unknown, options: QuoteVerificationOptions = {}): QuoteVerificationResult {
  let parsedInput: unknown;
  try {
    parsedInput = parseToken(tokenOrObject);
  } catch {
    return { valid: false, reasons: ["Quote token is not valid JSON or base64url JSON."] };
  }
  if (parsedInput && typeof parsedInput === "object" && !Array.isArray(parsedInput)) {
    const record = parsedInput as Record<string, unknown>;
    if (record.quote && typeof record.quote === "object" && !Array.isArray(record.quote)) {
      parsedInput = record.quote;
    }
  }
  const schema = quoteSchema.safeParse(parsedInput);
  if (!schema.success) {
    const detail = schema.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ");
    return { valid: false, reasons: [`Quote schema is invalid: ${detail}`] };
  }
  const quote = schema.data;

  const key = options.publicKeyOrSecret ?? options.secret ?? options.publicKey;
  const expectedAlg =
    options.publicKeyOrSecret !== undefined ? undefined : options.secret !== undefined ? "hmac-sha256" : options.publicKey && "ed25519";
  if (expectedAlg && quote.signature.alg !== expectedAlg) {
    return { valid: false, reasons: [`Quote signature is invalid because it does not use ${expectedAlg}.`] };
  }
  const signatureReasons = verifyQuoteSignature(quote, key);
  if (signatureReasons.length > 0) return { valid: false, reasons: signatureReasons };

  const nowValue = options.now ?? new Date();
  const nowMs = nowValue instanceof Date ? nowValue.getTime() : Date.parse(nowValue);
  const issuedMs = Date.parse(quote.issuedAt);
  const validMs = Date.parse(quote.validUntil);
  const timeReasons: string[] = [];
  if (!Number.isFinite(nowMs) || !Number.isFinite(issuedMs) || !Number.isFinite(validMs)) {
    timeReasons.push("Quote timestamps are invalid.");
  } else {
    if (validMs <= issuedMs) timeReasons.push("Quote validUntil must be after issuedAt.");
    if (nowMs >= validMs) timeReasons.push("Quote has expired.");
  }
  if (timeReasons.length > 0) return { valid: false, reasons: timeReasons };

  const expected = options.expected;
  if (expected) {
    const reasons: string[] = [];
    const expectedOfferId = expected.offerId ?? expected.offer?.id;
    const expectedRevision = expected.revision ?? expected.offer?.revision;
    const expectedFingerprint = expected.fingerprint ?? expected.offer?.fingerprint;
    const expectedDomain = expected.domain ?? expected.merchant?.domain;
    const expectedRequestHash = expected.requestHash ?? expected.request?.hash;
    if (expectedOfferId !== undefined && expectedOfferId !== quote.offer.id) {
      reasons.push("Quote offer id does not match the expected offer.");
    }
    if (expectedRevision !== undefined && expectedRevision !== quote.offer.revision) {
      reasons.push("Quote offer revision does not match the expected revision.");
    }
    if (expectedFingerprint !== undefined && expectedFingerprint !== quote.offer.fingerprint) {
      reasons.push("Quote offer fingerprint does not match the expected fingerprint.");
    }
    if (expectedDomain !== undefined && expectedDomain !== quote.merchant.domain) {
      reasons.push("Quote merchant domain does not match the expected domain.");
    }
    if (expectedRequestHash !== undefined && expectedRequestHash !== quote.request.hash) {
      reasons.push("Quote request hash does not match the expected request hash.");
    }
    if (expected.totals !== undefined && !expectedTotalsMatch(quote.totals, expected.totals)) {
      reasons.push("Quote totals do not match the expected totals.");
    }
    if (reasons.length > 0) return { valid: false, reasons };
  }

  return { valid: true, reasons: [], quote };
}
