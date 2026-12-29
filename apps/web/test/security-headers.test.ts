import { describe, expect, it } from "vitest";
import { MODEL_ORIGINS } from "../lib/agent/providers.js";
import { localToolsEnabled } from "../lib/local-tools.js";
import { sellerOfQuotePath } from "../lib/quote-path.js";
import { contentSecurityPolicy, SECURITY_HEADERS } from "../lib/security-headers.js";
import manifest from "../public/agent-manifest.json";

function directives(policy: string): Map<string, string[]> {
  return new Map(
    policy.split("; ").map((part) => {
      const [name = "", ...values] = part.split(" ");
      return [name, values];
    }),
  );
}

describe("security headers", () => {
  it("lets the page connect only to itself, the model providers and the listed partners", () => {
    const policy = directives(contentSecurityPolicy({ nonce: "abc", development: false }));
    expect(policy.get("connect-src")).toEqual(["'self'", ...MODEL_ORIGINS, ...manifest.allowed_peers]);
  });

  it("adds the seller of a quote page, and nothing that is not a plain host name", () => {
    const allowed = (path: string) =>
      directives(contentSecurityPolicy({ nonce: "abc", development: false, seller: sellerOfQuotePath(path) })).get("connect-src");
    const usual = allowed("/");
    expect(allowed("/agents/shop.example/quote")).toEqual([...(usual ?? []), "https://shop.example"]);
    for (const path of [
      "/agents/shop.example",
      "/agents/shop.example/quote/more",
      "/agents/*.example/quote",
      "/agents/shop.example%3B%20script-src%20*/quote",
      "/agents/shop.example; script-src */quote",
      "/agents/shop.example:8443/quote",
      "/agents/127.0.0.1/quote",
      "/agents/localhost/quote",
    ]) {
      expect(allowed(path), path).toEqual(usual);
    }
  });

  it("allows only scripts with this response's nonce and no framing", () => {
    const policy = directives(contentSecurityPolicy({ nonce: "abc", development: false }));
    expect(policy.get("default-src")).toEqual(["'none'"]);
    expect(policy.get("script-src")).toEqual(["'self'", "'nonce-abc'", "'strict-dynamic'"]);
    expect(policy.get("frame-ancestors")).toEqual(["'none'"]);
    expect(policy.get("base-uri")).toEqual(["'none'"]);
    expect(policy.get("form-action")).toEqual(["'self'"]);
    const development = contentSecurityPolicy({ nonce: "abc", development: true });
    expect(development).toContain("'unsafe-eval'");
    expect(development).toContain("ws:");
  });

  it("sets HSTS and frame protection on every response", () => {
    const headers = Object.fromEntries(SECURITY_HEADERS.map(({ key, value }) => [key, value]));
    expect(headers["Strict-Transport-Security"]).toMatch(/^max-age=\d{8}/);
    expect(headers["X-Frame-Options"]).toBe("DENY");
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(headers["Referrer-Policy"]).toBeTruthy();
  });

  it("shows the local-server pages in production only when XVOIS_LOCAL_TOOLS is true", () => {
    expect(localToolsEnabled({ NODE_ENV: "production" })).toBe(false);
    expect(localToolsEnabled({ NODE_ENV: "production", XVOIS_LOCAL_TOOLS: "1" })).toBe(false);
    expect(localToolsEnabled({ NODE_ENV: "production", XVOIS_LOCAL_TOOLS: "true" })).toBe(true);
    expect(localToolsEnabled({ NODE_ENV: "development" })).toBe(true);
  });
});
