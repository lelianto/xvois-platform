import { describe, expect, it } from "vitest";
import { containsSecret, isBlockedIp, redactText, resolveAllowedUrl, XvoisError } from "../src/index.js";

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function randomString(rng: () => number, alphabet: string, maxLength: number): string {
  const length = Math.floor(rng() * (maxLength + 1));
  let output = "";
  for (let index = 0; index < length; index += 1) {
    output += alphabet[Math.floor(rng() * alphabet.length)] ?? "";
  }
  return output;
}

describe("fuzz: URL policy", () => {
  it("never throws on randomized address strings and always blocks known private targets", () => {
    const rng = createRng(0x5eed);
    const alphabet = "0123456789abcdefABCDEF:.%[]_-gz";
    for (let iteration = 0; iteration < 600; iteration += 1) {
      const candidate = randomString(rng, alphabet, 48);
      expect(() => isBlockedIp(candidate)).not.toThrow();
      expect(typeof isBlockedIp(candidate)).toBe("boolean");
    }
    for (const blocked of [
      "127.0.0.1",
      "10.1.2.3",
      "169.254.169.254",
      "0.0.0.0",
      "100.64.0.1",
      "::1",
      "::ffff:127.0.0.1",
      "fe80::1",
      "fc00::1",
      "ff02::1",
      "2001:db8::1",
    ]) {
      expect(isBlockedIp(blocked), blocked).toBe(true);
    }
  });

  it("rejects randomized malformed URLs with typed XvoisError instances only", async () => {
    const rng = createRng(0xbadc0de);
    const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789:/?#[]@!$&'()*+,;=%.-_ \u0000\u00ff";
    const publicResolver = async () => ["93.184.216.34"];
    for (let iteration = 0; iteration < 400; iteration += 1) {
      const scheme = rng() < 0.5 ? "http://" : rng() < 0.7 ? "https://" : "";
      const candidate = `${scheme}${randomString(rng, alphabet, 60)}`;
      try {
        const resolved = await resolveAllowedUrl(candidate, {}, publicResolver);
        expect(["http:", "https:"]).toContain(resolved.url.protocol);
        expect(resolved.url.username).toBe("");
        expect(resolved.url.password).toBe("");
      } catch (error) {
        expect(error, `input=${JSON.stringify(candidate)}`).toBeInstanceOf(XvoisError);
      }
    }
    for (const rejected of [
      "javascript:alert(1)",
      "file:///etc/passwd",
      "http://user:pass@example.com/",
      "http://127.0.0.1/",
      "http://169.254.169.254/latest/meta-data",
      "not a url",
    ]) {
      await expect(resolveAllowedUrl(rejected, {}, publicResolver)).rejects.toBeInstanceOf(XvoisError);
    }
  });

  it("redacts randomized secret-shaped tokens without leaking them", () => {
    const rng = createRng(0xf00d);
    const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_-";
    for (let iteration = 0; iteration < 200; iteration += 1) {
      const body = randomString(rng, alphabet, 40).padEnd(24, "a");
      const secret = `AIza${body}`;
      const text = `token=${secret} end`;
      expect(containsSecret(text)).toBe(true);
      const redacted = redactText(text);
      expect(redacted).not.toContain(secret);
      expect(redacted).toContain("[REDACTED]");
    }
  });
});
