import { describe, expect, it } from "vitest";
import { parseNetwork, parsePartnerRef, selectNetwork } from "../../lib/agent/network.js";
import { SITE_MANIFEST, SITE_NETWORK } from "./fixtures.js";

const ENTRY = { name: "xvois_com", frontMan: "xvois_com_assistant" };

function withTools(tools: unknown[]): unknown {
  return { tools };
}

describe("published agent network", () => {
  it("selects only the network with the exact name", () => {
    expect(selectNetwork(SITE_MANIFEST, "xvois_com")).toEqual({ ...ENTRY, file: "xvois_com.network.json" });
    expect(() => selectNetwork(SITE_MANIFEST, "xvois")).toThrow(/does not list "xvois"/);
    expect(() => selectNetwork([], "xvois_com")).toThrow(/does not list/);
  });

  it("sorts each tool reference into agents, page tools and partners", () => {
    const network = parseNetwork(SITE_NETWORK, ENTRY);
    expect(network.agents.get("xvois_com_assistant")?.tools.map((tool) => [tool.kind, tool.name])).toEqual([
      ["agent", "xvois_com_catalog"],
      ["toolbox", "list_published_offers"],
      ["partner", "acmemail_example"],
    ]);
  });

  it("resolves a partner by the name bound in links.json", () => {
    const raw = withTools([{ name: "front", instructions: "Hi.", tools: ["acmemail"] }]);
    const network = parseNetwork(raw, { name: "n", frontMan: "front", links: { acmemail: "https://acmemail.example/acmemail_example" } });
    expect(network.agents.get("front")?.tools).toMatchObject([
      { kind: "partner", partner: { origin: "https://acmemail.example", networkName: "acmemail_example" } },
    ]);
  });

  it("rejects duplicate names, missing references and an invalid front agent before any model call", () => {
    const agent = { name: "front", instructions: "Hi.", tools: [] };
    expect(() => parseNetwork(withTools([agent, agent]), { name: "n", frontMan: "front" })).toThrow(/more than once/);
    expect(() => parseNetwork(withTools([{ ...agent, tools: ["ghost"] }]), { name: "n", frontMan: "front" })).toThrow(/ghost/);
    expect(() => parseNetwork(withTools([agent]), { name: "n", frontMan: "other" })).toThrow(/front agent/);
    expect(() => parseNetwork(withTools([{ name: "front", toolbox: "x" }]), { name: "n", frontMan: "front" })).toThrow(/front agent/);
    expect(() => parseNetwork({}, { name: "n", frontMan: "front" })).toThrow(/no agents/);
  });

  it("never offers tools it cannot run, such as remote servers and page code", () => {
    const raw = withTools([
      { name: "front", instructions: "Hi.", tools: ["coded", { url: "https://x.example/mcp" }] },
      { name: "coded", class: "a.b.C" },
    ]);
    expect(parseNetwork(raw, { name: "n", frontMan: "front" }).agents.get("front")?.tools).toEqual([]);
  });

  it("reads a partner address and refuses unsafe ones", () => {
    expect(parsePartnerRef("https://acmemail.example/acmemail_example", "AcmeMail")).toEqual({
      url: "https://acmemail.example/acmemail_example",
      origin: "https://acmemail.example",
      host: "acmemail.example",
      base: "https://acmemail.example/",
      networkName: "acmemail_example",
      label: "AcmeMail",
    });
    expect(parsePartnerRef("https://peer.example/agents/transit").base).toBe("https://peer.example/agents/");
    for (const bad of [
      "http://acmemail.example/a",
      "https://u:p@acmemail.example/a",
      "https://acmemail.example/",
      "javascript:alert(1)",
      "/a",
    ]) {
      expect(() => parsePartnerRef(bad), bad).toThrow();
    }
  });
});
