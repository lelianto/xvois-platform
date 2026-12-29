import { createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createCompactSigner, verifyCompact } from "../src/index.js";

// RFC 8032 section 7.1, test 1.
const SEED = Buffer.from("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60", "hex");
const PUBLIC = Buffer.from("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a", "hex").toString("base64url");
const payload = { typ: "test", b: 1, a: { d: "é", c: [2, 1] } };

describe("compact Ed25519 tokens", () => {
  it("uses the contract format and the RFC 8032 key pair", async () => {
    const signer = createCompactSigner(SEED, "k1");
    expect(signer).toMatchObject({ alg: "ed25519", keyId: "k1", publicKey: PUBLIC });
    const token = await signer.sign(payload);
    const [body, signature] = token.split(".");
    expect(Buffer.from(body!, "base64url").toString("utf8")).toBe('{"a":{"c":[2,1],"d":"é"},"b":1,"typ":"test"}');
    expect(Buffer.from(signature!, "base64url")).toHaveLength(64);
    expect(verifyCompact(token, PUBLIC)).toEqual({ valid: true, reasons: [], payload });
  });

  it("accepts raw, PEM and KeyObject keys and derives a stable key id", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    const signer = createCompactSigner(pem);
    expect(signer.keyId).toBe(createCompactSigner(privateKey).keyId);
    expect(signer.keyId).toMatch(/^ed25519-[0-9a-f]{12}$/);
    const token = await signer.sign(payload);
    for (const key of [publicKey, publicKey.export({ format: "pem", type: "spki" }).toString(), signer.publicKey]) {
      expect(verifyCompact(token, key).valid).toBe(true);
    }
  });

  it("rejects a changed payload, a changed signature, another key and re-encoded tokens", async () => {
    const token = await createCompactSigner(SEED).sign(payload);
    const [body, signature] = token.split(".") as [string, string];
    const forged = Buffer.from('{"typ":"test"}').toString("base64url");
    const otherKey = createCompactSigner(generateKeyPairSync("ed25519").privateKey).publicKey;
    // The last character of an 86-character signature has unused bits: a loose decoder accepts variants.
    const last = signature.at(-1)!;
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const variant = signature.slice(0, -1) + alphabet[alphabet.indexOf(last) + 1];
    expect(Buffer.from(variant, "base64url").equals(Buffer.from(signature, "base64url"))).toBe(true);
    for (const bad of [
      `${forged}.${signature}`,
      `${body}.${"A".repeat(86)}`,
      `${body}.${variant}`,
      `${token}=`,
      `${token}.x`,
      body,
      "",
      7,
    ]) {
      expect(verifyCompact(bad, PUBLIC).valid, String(bad).slice(-12)).toBe(false);
    }
    expect(verifyCompact(token, otherKey).valid).toBe(false);
  });

  it("rejects signed payloads that are not canonical objects, and keys that are not Ed25519", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    for (const text of ['{"b":1,"a":2}', '{"a":1,"a":2}', "[1]", "null", "not json"]) {
      const body = Buffer.from(text);
      const token = `${body.toString("base64url")}.${sign(null, body, privateKey).toString("base64url")}`;
      expect(verifyCompact(token, publicKey).valid, text).toBe(false);
    }
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
    expect(() => createCompactSigner(rsa.privateKey)).toThrow(/Ed25519/);
    expect(() => createCompactSigner(createPublicKey(privateKey))).toThrow(/Ed25519/);
    expect(() => createCompactSigner("not a key")).toThrow(/could not be read/);
    expect(verifyCompact("a.b", "not a key").valid).toBe(false);
    expect(() => createCompactSigner(SEED).signSync([] as never)).toThrow(/object/);
  });
});
