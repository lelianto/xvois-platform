import { createPublicKey } from "node:crypto";
import { describe, expect, it } from "vitest";
import { findQuotePublicKey, quoteJwks } from "../lib/quote-jwks";
import { createTestKey, TEST_KEY_ID } from "./seller-fixture";

const { publicKey } = createTestKey();

describe("quote JWKS", () => {
  it("publishes a standard public JWK that Node can import", () => {
    const { keys } = quoteJwks(TEST_KEY_ID, publicKey);
    expect(keys).toEqual([{ kid: TEST_KEY_ID, kty: "OKP", crv: "Ed25519", x: publicKey, use: "sig" }]);
    expect(createPublicKey({ format: "jwk", key: keys[0] }).export({ format: "jwk" }).x).toBe(publicKey);
  });

  it("accepts the selected key alongside other keys during rotation", () => {
    const [key] = quoteJwks(TEST_KEY_ID, publicKey).keys;
    const oldKey = quoteJwks("previous", createTestKey().publicKey).keys[0];
    expect(findQuotePublicKey({ keys: [oldKey, { ...key, alg: "Ed25519", key_ops: ["verify"] }] }, TEST_KEY_ID)).toBe(publicKey);
    expect(findQuotePublicKey({ keys: [oldKey] }, TEST_KEY_ID)).toBeUndefined();
  });

  it("rejects duplicate IDs, private key data, wrong purpose and unsupported algorithms", () => {
    const [key] = quoteJwks(TEST_KEY_ID, publicKey).keys;
    for (const keys of [
      [key, key],
      [{ ...key, d: publicKey }],
      [{ ...key, use: "enc" }],
      [{ ...key, key_ops: ["sign"] }],
      [{ ...key, alg: "ES256" }],
      [{ ...key, crv: "X25519" }],
      [{ ...key, x: "short" }],
    ]) {
      expect(findQuotePublicKey({ keys }, TEST_KEY_ID)).toBeUndefined();
    }
  });
});
