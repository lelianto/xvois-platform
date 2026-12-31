import { describe, expect, it, vi } from "vitest";
import { robotsFile, siteMap } from "../../lib/server/crawl-files.js";

const at = "https://xvois.example";
const live = (...domains: string[]) => ({ live: async () => domains.map((domain) => ({ domain })) });

describe("the files for search engines and assistants", () => {
  it("lists the page of every live agent, whoever the seller is", async () => {
    const pages = (await siteMap(at, live("shop.example", "www.hotel.example", "xn--tok-una.example"))).map(({ url }) => url);
    expect(pages).toContain(`${at}/`);
    expect(pages).toContain(`${at}/developers/seller-setup`);
    expect(pages).toContain(`${at}/developers/buyer-setup`);
    for (const domain of ["shop.example", "www.hotel.example", "xn--tok-una.example"]) expect(pages).toContain(`${at}/agents/${domain}`);
    expect(new Set(pages).size).toBe(pages.length);
  });

  it("leaves out pages that need an account", async () => {
    const pages = (await siteMap(at, live())).map(({ url }) => new URL(url).pathname);
    expect(pages.filter((path) => /^\/(?:account|sites$|sites\/(?!new)|signin|api|oauth|actions)/.test(path))).toEqual([]);
  });

  it("still lists the fixed pages when the sellers cannot be read", async () => {
    const onError = vi.fn();
    const broken = { live: async () => Promise.reject(new Error("store is down")) };
    expect((await siteMap(at, broken, onError)).map(({ url }) => url)).toContain(`${at}/`);
    expect(onError).toHaveBeenCalledOnce();
  });

  it("lets everybody read the agents and names the site map", () => {
    const { rules, sitemap } = robotsFile(at);
    expect(sitemap).toBe(`${at}/sitemap.xml`);
    expect(rules).toMatchObject({ userAgent: "*", allow: "/" });
    const closed = [(rules as { disallow: string[] }).disallow].flat();
    expect(closed).toContain("/api/");
    for (const path of [
      "/agents/shop.example",
      "/agents/shop.example/agent-card.json",
      "/sites/new",
      "/a2a",
      "/mcp",
      "/mcp/sellers",
      "/openapi.json",
      "/llms.txt",
      "/.well-known/ai-catalog.json",
    ]) {
      expect(closed.filter((start) => path.startsWith(start))).toEqual([]);
    }
  });
});
