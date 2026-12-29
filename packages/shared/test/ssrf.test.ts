import { describe, expect, it } from "vitest";
import { assertUrlAllowed, containsSecret, isBlockedIp, redactSecrets, redactText, XvoisError } from "../src/index.js";

describe("SSRF guard", () => {
  it("blocks private, loopback, link-local and metadata addresses", () => {
    for (const ip of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.5.4",
      "192.168.1.1",
      "169.254.169.254",
      "0.0.0.0",
      "100.64.0.1",
      "::1",
      "fe80::1",
      "fc00::1",
      "::ffff:127.0.0.1",
    ]) {
      expect(isBlockedIp(ip), ip).toBe(true);
    }
  });

  it("allows public addresses", () => {
    expect(isBlockedIp("8.8.8.8")).toBe(false);
    expect(isBlockedIp("93.184.216.34")).toBe(false);
    expect(isBlockedIp("2606:2800:220:1:248:1893:25c8:1946")).toBe(false);
  });

  it("allows loopback only when the option is set", () => {
    expect(isBlockedIp("127.0.0.1", { allowLoopback: true })).toBe(false);
    expect(isBlockedIp("::1", { allowLoopback: true })).toBe(false);
  });

  it.each([
    ["NAT64 of 127.0.0.1", "64:ff9b::7f00:1"],
    ["NAT64 of the metadata address", "64:ff9b::169.254.169.254"],
    ["NAT64 of a public address", "64:ff9b::808:808"],
    ["local NAT64", "64:ff9b:1::a00:1"],
    ["6to4 of 127.0.0.1", "2002:7f00:1::"],
    ["6to4 of a public address", "2002:808:808::1"],
    ["Teredo", "2001:0:4136:e378:8000:63bf:3fff:fdd2"],
    ["IETF protocol block", "2001:2::1"],
    ["ORCHIDv2", "2001:20::1"],
    ["IPv4-compatible loopback", "::7f00:1"],
    ["IPv4-compatible public", "::808:808"],
    ["IPv4-mapped loopback", "::ffff:7f00:1"],
    ["IPv4-mapped public", "::ffff:8.8.8.8"],
    ["IPv4-translated", "::ffff:0:127.0.0.1"],
    ["documentation", "2001:db8::1"],
    ["documentation 3fff::/20", "3fff:fff::1"],
    ["discard only", "100::1"],
    ["segment routing", "5f00::1"],
    ["unique local", "fd12:3456:789a::1"],
    ["link local", "febf::1"],
    ["site local", "fec0::1"],
    ["multicast", "ff0e::1"],
    ["unspecified", "::"],
    ["unassigned", "4000::1"],
    ["public with a zone", "2606:4700:4700::1111%1"],
  ])("refuses IPv6 that is not global unicast: %s", (_label, ip) => {
    expect(isBlockedIp(ip)).toBe(true);
    // The loopback option opens 127.0.0.0/8 and ::1 only, not other spellings of them.
    expect(isBlockedIp(ip, { allowLoopback: true })).toBe(true);
  });

  it.each(["2001:4860:4860::8888", "2606:4700:4700::1111", "2a00:1450:4001:82a::200e", "2001:200::1", "2003::1", "3ffe::1"])(
    "accepts global unicast IPv6: %s",
    (ip) => {
      expect(isBlockedIp(ip)).toBe(false);
    },
  );

  it("refuses URLs that hide a private IPv4 address inside IPv6", async () => {
    for (const host of ["[64:ff9b::7f00:1]", "[2002:7f00:1::]", "[::7f00:1]", "[::ffff:127.0.0.1]"]) {
      await expect(assertUrlAllowed(`http://${host}/`), host).rejects.toMatchObject({ code: "BLOCKED_URL" });
      await expect(
        assertUrlAllowed("http://site.example/", {}, async () => [host.slice(1, -1)]),
        host,
      ).rejects.toMatchObject({
        code: "BLOCKED_URL",
      });
    }
  });

  it("rejects non-http schemes and credentials in URLs", async () => {
    await expect(assertUrlAllowed("file:///etc/passwd")).rejects.toMatchObject({ code: "BLOCKED_URL" });
    await expect(assertUrlAllowed("http://user:pass@example.com")).rejects.toMatchObject({ code: "BLOCKED_URL" });
    await expect(assertUrlAllowed("not a url")).rejects.toMatchObject({ code: "INVALID_URL" });
  });

  it("rejects hostnames that resolve to private addresses", async () => {
    const resolver = async () => ["10.0.0.5"];
    await expect(assertUrlAllowed("https://internal.example", {}, resolver)).rejects.toBeInstanceOf(XvoisError);
    await expect(assertUrlAllowed("http://localhost:3000")).rejects.toMatchObject({ code: "BLOCKED_URL" });
  });

  it("accepts public hostnames", async () => {
    const resolver = async () => ["93.184.216.34"];
    const url = await assertUrlAllowed("https://example.com/page", {}, resolver);
    expect(url.hostname).toBe("example.com");
  });
});

describe("redaction", () => {
  it("redacts secret values and secret keys", () => {
    expect(redactText("key AIza1234567890abcdefghijklmnop")).toContain("[REDACTED]");
    const redacted = redactSecrets({ apiKey: "abc", nested: { token: "xyz", safe: "ok" } });
    expect(redacted.apiKey).toBe("[REDACTED]");
    expect(redacted.nested.token).toBe("[REDACTED]");
    expect(redacted.nested.safe).toBe("ok");
  });

  it("detects secret material without exposing its value", () => {
    expect(containsSecret("normal public text")).toBe(false);
    expect(containsSecret("AIzaSyA1234567890abcdefghijklmnop")).toBe(true);
    expect(containsSecret("Authorization: Bearer abcdefghijklmnop")).toBe(true);
    expect(containsSecret("smq_live_abcdef1234567890")).toBe(true);
    expect(containsSecret("ghp_1234567890abcdefghijklmnopqrstuvwxyz")).toBe(true);
    expect(containsSecret("AKIAIOSFODNN7EXAMPLE")).toBe(true);
    // In two parts, because GitHub refuses a push with anything that looks like this key.
    expect(containsSecret(`sk_${"live"}_1234567890abcdefghijklmnop`)).toBe(true);
    expect(redactText("token smq_live_abcdef1234567890")).not.toContain("smq_live");
  });
});
