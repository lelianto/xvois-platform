import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEAL_HOME_FACTS,
  HOME_COPY,
  HOME_FACTS,
  PROVIDER_STEPS,
  capabilityKindLabel,
  friendlyCompileError,
  riskLevelLabel,
  validateServiceUrl,
} from "../lib/plain-language.js";

const JARGON =
  /\b(compile|compiler|bundle|capability|capabilities|runtime|manifest|discovery|adapter|adapters|MCP|A2A|WebMCP|publish gate|capability IR)\b/i;
const NON_ENGLISH = /\b(yang|dan|untuk|dengan|layanan|pencari|penyedia|kembali|mulai|halaman)\b/i;

async function read(relative: string): Promise<string> {
  return readFile(resolve(process.cwd(), relative), "utf8");
}

describe("plain-language entry paths", () => {
  it("explains what buyers and seller websites can do in plain English", () => {
    expect(HOME_COPY.promise).toBe("Commerce for the Agentic Web");
    expect(HOME_COPY.detail).toMatch(/find sellers with Vois/i);
    expect(HOME_COPY.detail).toMatch(/connect a buying assistant you already run/i);
    expect(HOME_COPY.detail).toMatch(/publish a Seller Agent for your business/i);
    const facts = [...HOME_FACTS, ...DEAL_HOME_FACTS].flatMap(({ title, detail }) => [title, detail]);
    for (const text of [...Object.values(HOME_COPY), ...facts]) {
      expect(text).not.toMatch(JARGON);
      expect(text).not.toMatch(NON_ENGLISH);
    }
  });

  it("explains the provider flow in three plain English steps", () => {
    expect(PROVIDER_STEPS).toHaveLength(3);
    for (const step of PROVIDER_STEPS) {
      expect(step.title.length).toBeGreaterThan(0);
      expect(step.title).not.toMatch(JARGON);
      expect(step.title).not.toMatch(NON_ENGLISH);
      expect(step.detail).not.toMatch(JARGON);
      expect(step.detail).not.toMatch(NON_ENGLISH);
    }
  });

  it("validates service links with actionable English messages", () => {
    expect(validateServiceUrl("")).toBe("Enter your service website address.");
    expect(validateServiceUrl("   ")).toBe("Enter your service website address.");
    expect(validateServiceUrl("example.com")).toContain("http://");
    expect(validateServiceUrl("ftp://example.com")).toContain("http://");
    expect(validateServiceUrl("https://example.com")).toBeNull();
    expect(validateServiceUrl("  https://example.com/  ")).toBeNull();
    expect(validateServiceUrl("http://127.0.0.1:4173")).toBeNull();
  });

  it("turns capability kinds and risk levels into plain words", () => {
    expect(capabilityKindLabel("read_page")).toBe("Reads information");
    expect(capabilityKindLabel("api_read")).toBe("Gets data");
    expect(capabilityKindLabel("navigate")).toBe("Opens a page");
    expect(capabilityKindLabel("site_action")).toBe("Site action");
    expect(capabilityKindLabel("a2a_skill")).toBe("Partner service");
    expect(capabilityKindLabel("something_new")).toBe("Service");
    expect(riskLevelLabel("low")).toBe("Low risk");
    expect(riskLevelLabel("medium")).toBe("Needs review");
    expect(riskLevelLabel("high")).toBe("Needs approval");
    expect(riskLevelLabel("unknown")).toBe("Needs review");
  });

  it("maps common compile failures to next steps in plain language", () => {
    expect(friendlyCompileError("STUDIO_UNAVAILABLE", "Could not reach the local Studio")).toContain("npm run xvois -- studio");
    expect(friendlyCompileError("COMPILE_BUSY", "A compile is already running.")).toContain("Wait");
    expect(friendlyCompileError("BLOCKED_BY_ROBOTS", "Blocked by robots.txt")).toContain("does not allow");
    expect(friendlyCompileError("RATE_LIMITED", "Too many requests.")).toContain("Try again");
    expect(friendlyCompileError("SOMETHING_ELSE", "internal trace leak")).not.toContain("internal trace leak");
  });

  it("puts the promise, the agent chat and one buyer entry point on the home page", async () => {
    // The page may promise deals only where they are switched on.
    expect(await read("apps/web/app/page.tsx")).toContain("<Home deals={dealsOn()}");
    const home = await read("apps/web/components/home.tsx");
    expect(home).toContain("const copy = HOME_COPY");
    expect(home).toContain("<AgentChat />");
    expect(home).toContain("<BudgetSearchLink />");
    expect(home).not.toContain('href="/quote-desk"');
    expect(home).not.toMatch(/search for/i);
    const layout = await read("apps/web/app/layout.tsx");
    expect(layout).toContain('localToolsEnabled() ? [] : ["/provider", "/actions"]');
    expect(layout).toContain("<SiteHeader />");
    expect(layout).toContain("<SiteFooter hidden={hidden} />");
  });

  it("hides the pages that need a local server behind one setting", async () => {
    for (const page of ["provider", "actions"]) {
      expect(await read(`apps/web/app/${page}/page.tsx`)).toContain("if (!localToolsEnabled()) notFound();");
    }
    for (const route of ["compile", "control-plane/[...path]"]) {
      expect(await read(`apps/web/app/api/xvois/${route}/route.ts`)).toContain("if (!localToolsEnabled()) return");
    }
  });

  it("labels websites outside the directory and explains search data use on the privacy page", async () => {
    const search = await read("apps/web/components/seller-search.tsx");
    expect(search).toContain("Not joined");
    expect(search).toContain("nobody confirmed them");
    const privacy = await read("apps/web/components/privacy-page.tsx");
    expect(privacy).toContain("Parallel or Tavily can search the public web");
  });

  it("hides technical detail inside an expandable developer section on the provider page", async () => {
    const studio = await read("apps/web/components/xvois-studio.tsx");
    expect(studio).toContain("Technical details for developers");
    expect(studio).toContain("aria-expanded");
    expect(studio).toContain("See technical details");
    expect(studio).not.toContain("Turn a public website into inspectable agent capabilities");
    expect(studio).not.toMatch(NON_ENGLISH);
  });
});
