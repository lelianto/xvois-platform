import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseNetwork, selectNetwork } from "../lib/agent/network.js";
import { createSellerTools } from "../lib/agent/seller-tools.js";
import { SITE_NETWORK_NAME } from "../lib/agent/site.js";

const SELLER_TOOLS = ["find_sellers", "list_seller_offers", "price_deal", "request_deal"];

async function readPublic(name: string): Promise<any> {
  return JSON.parse(await readFile(resolve(process.cwd(), "apps/web/public", name), "utf8"));
}

describe("published agent files of xvois.com", () => {
  it("name no other site as a partner and stay closed", async () => {
    const manifest = await readPublic("agent-manifest.json");
    expect(manifest.allowed_peers).toEqual([]);
    expect(manifest.peer_policy.mode).toBe("closed");
    expect((await readPublic("links.json")).networks.xvois_com).toEqual({});
  });

  it("describe a network the page can run, with only tools the page has", async () => {
    const manifest = await readPublic("agent-manifest.json");
    const entry = selectNetwork(manifest, SITE_NETWORK_NAME);
    const network = parseNetwork(await readPublic(entry.file), entry);
    expect(network.agents.get(entry.frontMan)?.tools.map((tool) => tool.name)).toEqual([
      "xvois_com_catalog",
      "list_published_offers",
      "read_site_overview",
      "website_request_quote",
      ...SELLER_TOOLS,
    ]);
    expect(manifest.actions.agentTools).toEqual(["list_published_offers", "read_site_overview", "request_quote", ...SELLER_TOOLS]);
    expect(manifest.actions.effects.irreversible).toEqual(["request_deal"]);
    const tools = createSellerTools({ askVisitor: async () => null });
    expect(Object.keys(tools)).toEqual(SELLER_TOOLS);
  });

  it("describe the public site at its own address, without the hidden pages", async () => {
    for (const name of ["agent-manifest.json", "xvois_com.network.json", ".well-known/xvois-offers.json"]) {
      const text = JSON.stringify(await readPublic(name));
      expect(text, name).not.toMatch(/127\.0\.0\.1|localhost|read_provider|xvois\.com\/(provider|actions)/);
    }
    expect((await readPublic("agent-manifest.json")).xvois.site.url).toBe("https://xvois.com/");
  });
});
