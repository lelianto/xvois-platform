import { describe, expect, it } from "vitest";
import { parseArgs } from "../src/args.js";

describe("CLI argument parsing", () => {
  it("parses MCP rate-limit flags", () => {
    const defaults = parseArgs(["mcp", "out/bundle", "--grant", "site:read"]);
    expect(defaults.rateLimit).toBeUndefined();

    const custom = parseArgs(["mcp", "out/bundle", "--grant", "site:read", "--rate-limit", "5", "--rate-limit-window", "30"]);
    expect(custom.rateLimit).toEqual({ maxRequests: 5, windowMs: 30_000 });

    const disabled = parseArgs(["mcp", "out/bundle", "--no-rate-limit"]);
    expect(disabled.rateLimit).toBe(false);

    const defaultWindow = parseArgs(["mcp", "out/bundle", "--rate-limit", "7"]);
    expect(defaultWindow.rateLimit).toEqual({ maxRequests: 7, windowMs: 60_000 });
  });

  it("rejects invalid rate-limit values by keeping the default", () => {
    expect(parseArgs(["mcp", "out/bundle", "--rate-limit", "0"]).rateLimit).toBeUndefined();
    expect(parseArgs(["mcp", "out/bundle", "--rate-limit", "-3"]).rateLimit).toBeUndefined();
    expect(parseArgs(["mcp", "out/bundle", "--rate-limit", "abc"]).rateLimit).toBeUndefined();
    expect(parseArgs(["mcp", "out/bundle", "--rate-limit", "5", "--rate-limit-window", "0"]).rateLimit ?? {}).toMatchObject({
      maxRequests: 5,
    });
  });

  it("parses owner-flow and registry command flags", () => {
    const approve = parseArgs([
      "owner-approve",
      "out/bundle",
      "submit_booking",
      "--owner",
      "Ada",
      "--domain-record",
      "domain.json",
      "--approval-out",
      "approval.json",
      "--require-approval",
    ]);
    expect(approve.positionals).toEqual(["out/bundle", "submit_booking"]);
    expect(approve.owner).toBe("Ada");
    expect(approve.domainRecord).toBe("domain.json");
    expect(approve.approvalOut).toBe("approval.json");
    expect(approve.requiresApproval).toBe(true);

    const registry = parseArgs(["registry", "publish", "out/bundle", "--registry", "registry-dir", "--version", "1.2.3"]);
    expect(registry.positionals).toEqual(["out/bundle"]);
    expect(registry.registryDir).toBe("registry-dir");
    expect(registry.bundleVersion).toBe("1.2.3");
  });

  it("parses domain verification flags", () => {
    const parsed = parseArgs(["verify-domain", "https://hotel.example/", "--token", "abc", "--method", "dns-txt"]);
    expect(parsed.positionals).toEqual(["https://hotel.example/"]);
    expect(parsed.domainToken).toBe("abc");
    expect(parsed.domainMethod).toBe("dns-txt");
  });
});
