import { describe, expect, it } from "vitest";
import { discoverCapabilities, extractPage } from "../src/index.js";

const NOW = "2026-01-01T00:00:00.000Z";
const HOME = `<html><head><title>Tours</title></head><body><h1>Tours</h1><p>Daily tours from the harbor.</p>
<a href="/rooms">Rooms</a><a href="/pricing">Pricing</a><a href="/login">Login</a></body></html>`;
const ROOMS = `<html><head><title>Rooms</title></head><body><h1>Rooms</h1><p>Private room from 80 USD per night.</p></body></html>`;
const PRICING = `<html><head><title>Pricing</title></head><body><h1>Pricing</h1><p>Starter 19 USD per month. Pro 69 USD per month.</p></body></html>`;
const LOGIN = `<html><head><title>Login</title></head><body><h1>Sign in</h1><p>Sign in to manage your account and bookings.</p>
<form method="post"><input name="email"><input name="password" type="password"></form></body></html>`;
const THIN = `<html><head><title>Thanks</title></head><body><p>ok</p></body></html>`;

describe("multi-page HTML discovery", () => {
  it("creates a read_page capability for each crawled content page and skips login or thin pages", () => {
    const pages = [
      extractPage(HOME, "https://tours.example/"),
      extractPage(ROOMS, "https://tours.example/rooms"),
      extractPage(PRICING, "https://tours.example/pricing"),
      extractPage(LOGIN, "https://tours.example/login"),
      extractPage(THIN, "https://tours.example/thanks"),
    ];
    const result = discoverCapabilities(pages, NOW);
    const byId = new Map(result.capabilities.map((capability) => [capability.id, capability]));

    const pricing = byId.get("read_pricing");
    expect(pricing).toBeDefined();
    expect(pricing?.status).toBe("discovered");
    expect(pricing?.name).toBe("Read Pricing");
    expect(pricing?.invocation).toEqual({ kind: "read_page", pageUrl: "https://tours.example/pricing" });
    expect(pricing?.riskLevel).toBe("low");
    expect(pricing?.permissions).toEqual([{ scope: "site:read", reason: "Reads public page content.", requiresApproval: false }]);
    expect(pricing?.inputSchema.required).toEqual(["topic"]);
    expect(pricing?.evidence.some((item) => item.type === "page" && item.url === "https://tours.example/pricing")).toBe(true);
    expect(pricing?.source).toMatchObject({ adapter: "html", url: "https://tours.example/pricing" });

    const rooms = byId.get("read_rooms");
    expect(rooms?.invocation).toEqual({ kind: "read_page", pageUrl: "https://tours.example/rooms" });

    expect(byId.has("read_login")).toBe(false);
    expect(byId.has("read_thanks")).toBe(false);
    expect(result.skipped.some((item) => item.url === "https://tours.example/login" && /password|login/i.test(item.reason))).toBe(true);

    for (const capability of result.capabilities) {
      expect(capability.status).toBe("discovered");
      expect(capability.id).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(capability.id.length).toBeLessThanOrEqual(64);
    }
  });

  it("keeps nested path ids unique and readable", () => {
    const pages = [
      extractPage(HOME, "https://tours.example/"),
      extractPage(
        `<html><head><title>Pro</title></head><body><p>Pro plan details and billing rules.</p></body></html>`,
        "https://tours.example/plans/pro",
      ),
      extractPage(
        `<html><head><title>Teams</title></head><body><p>Team plan details and billing rules.</p></body></html>`,
        "https://tours.example/plans/teams",
      ),
    ];
    const result = discoverCapabilities(pages, NOW);
    const ids = result.capabilities.map((capability) => capability.id);
    expect(ids).toContain("read_plans_pro");
    expect(ids).toContain("read_plans_teams");
    expect(new Set(ids).size).toBe(ids.length);
  });
});
