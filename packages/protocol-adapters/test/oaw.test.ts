import { describe, expect, it } from "vitest";
import { buildAgentBundle, discoverCapabilities, extractPage } from "@xvois/compiler";
import { buildOawArtifacts, validateOawArtifacts } from "../src/index.js";

const HTML = `<html><head><title>Harbor Tours</title></head><body><h1>Harbor Tours</h1><p>Daily boat tours at 10:00.</p>
<a href="/tours">Tours</a><form action="/book" method="post"><input name="name"></form></body></html>`;

describe("Open Agentic Web adapter", () => {
  it("produces valid public artifacts", () => {
    const candidates = discoverCapabilities([extractPage(HTML, "https://tours.example/")]);
    const bundle = buildAgentBundle({
      site: { url: "https://tours.example/", title: "Harbor Tours" },
      capabilities: candidates.capabilities,
      publishable: (capability) => capability.id === "read_site_overview",
    });
    const files = buildOawArtifacts(bundle).files;
    expect(validateOawArtifacts(files)).toEqual({ ok: true, issues: [] });

    const manifest = JSON.parse(files["agent-manifest.json"] ?? "{}");
    expect(manifest.name).toBe("tours_example");
    expect(manifest.front_man).toBe("tours_example_assistant");
    expect(files["links.json"]).toBeDefined();

    const network = JSON.parse(files[`${manifest.name}.network.json`] ?? "{}");
    expect(network.tools[0].name).toBe(manifest.front_man);
    expect(network.tools[0].tools).toEqual(["tours_example_catalog", "list_published_offers"]);
    expect(network.tools[1].name).toBe("tours_example_catalog");
    expect(network.tools[1].tools).toEqual([]);
  });

  it("reports missing or invalid artifacts", () => {
    expect(validateOawArtifacts({}).ok).toBe(false);
    const files = { "agent-manifest.json": JSON.stringify({ name: "x", front_man: "a", hocon: "a.json" }), "links.json": "{}" };
    const check = validateOawArtifacts(files);
    expect(check.ok).toBe(false);
    expect(check.issues.length).toBeGreaterThan(0);
  });

  it("emits llms.txt, MCP tool descriptors, and an A2A Agent Card", () => {
    const candidates = discoverCapabilities([extractPage(HTML, "https://tours.example/")]);
    const bundle = buildAgentBundle({
      site: { url: "https://tours.example/", title: "Harbor Tours" },
      capabilities: candidates.capabilities,
      publishable: (capability) => capability.id === "read_site_overview",
    });
    const files = buildOawArtifacts(bundle).files;

    expect(files["llms.txt"]).toContain("# Harbor Tours");
    expect(files["llms.txt"]).toContain("https://tours.example/");
    expect(files["llms.txt"]).toContain("read_site_overview");

    const mcp = JSON.parse(files["mcp-tools.json"] ?? "{}") as {
      server: { name: string };
      tools: Array<{ name: string; inputSchema: unknown; annotations: { readOnlyHint: boolean } }>;
    };
    expect(mcp.server.name).toBe("tours_example");
    expect(mcp.tools).toHaveLength(1);
    expect(mcp.tools[0]?.name).toBe("read_site_overview");
    expect(mcp.tools[0]?.annotations.readOnlyHint).toBe(true);

    const card = JSON.parse(files[".well-known/agent-card.json"] ?? "{}") as {
      name: string;
      supportedInterfaces: unknown[];
      skills: Array<{ id: string; name: string }>;
    };
    expect(card.name).toBe("tours_example");
    expect(card.supportedInterfaces).toEqual([{ url: "https://tours.example/a2a", protocolBinding: "JSONRPC", protocolVersion: "1.0" }]);
    expect(card.skills.map((skill) => skill.id)).toEqual(["read_site_overview"]);
  });

  it("keeps non-runnable capability kinds out of MCP tools", () => {
    const candidates = discoverCapabilities([extractPage(HTML, "https://tours.example/")]);
    const bundle = buildAgentBundle({
      site: { url: "https://tours.example/", title: "Harbor Tours" },
      capabilities: candidates.capabilities,
      publishable: (capability) => capability.id === "read_site_overview" || capability.id === "open_site_page",
    });
    const files = buildOawArtifacts(bundle).files;
    const mcp = JSON.parse(files["mcp-tools.json"] ?? "{}") as { tools: Array<{ name: string }> };
    expect(mcp.tools.map((tool) => tool.name)).toEqual(["read_site_overview"]);
    expect(files["llms.txt"]).toContain("open_site_page");
  });

  it("publishes the challenge manifest fields: router, peer policy, two agents, and network links", () => {
    const candidates = discoverCapabilities([extractPage(HTML, "https://tours.example/")]);
    const bundle = buildAgentBundle({
      site: { url: "https://tours.example/", title: "Harbor Tours" },
      capabilities: candidates.capabilities,
      publishable: (capability) => capability.id === "read_site_overview",
    });
    const files = buildOawArtifacts(bundle).files;
    const manifest = JSON.parse(files["agent-manifest.json"] ?? "{}") as {
      brand: string;
      networks: Array<{ name: string; front_man: string; hocon: string; description?: string; sample_queries?: string[] }>;
      llm_router: { base_url?: string; byok_router?: string; mock?: boolean };
      peer_policy: { mode?: string; deny_origins?: string[] };
      allowed_peers: string[];
    };
    expect(manifest.brand).toBe("Harbor Tours");
    expect(manifest.llm_router.base_url).toMatch(/^https:\/\//);
    expect(manifest.llm_router.byok_router).toMatch(/^https:\/\//);
    expect(typeof manifest.llm_router.mock).toBe("boolean");
    expect(manifest.peer_policy).toMatchObject({ mode: "closed" });
    expect(Array.isArray(manifest.peer_policy.deny_origins)).toBe(true);
    expect(Array.isArray(manifest.allowed_peers)).toBe(true);
    expect(manifest.networks).toHaveLength(1);
    expect(manifest.networks[0]).toMatchObject({ name: "tours_example", front_man: "tours_example_assistant" });
    expect(manifest.networks[0]?.description).toBeTruthy();
    expect(manifest.networks[0]?.sample_queries?.length).toBeGreaterThan(0);

    const network = JSON.parse(files["tours_example.network.json"] ?? "{}") as {
      tools: Array<{ name: string; instructions?: string; tools?: string[] }>;
    };
    expect(network.tools.length).toBeGreaterThanOrEqual(2);
    expect(new Set(network.tools.map((tool) => tool.name)).size).toBe(network.tools.length);
    const front = network.tools.find((tool) => tool.name === manifest.front_man);
    expect(front?.instructions).toContain("Harbor Tours");
    expect((front?.tools ?? []).length).toBeGreaterThanOrEqual(1);
    expect(front?.tools?.some((name) => name !== manifest.front_man)).toBe(true);
    expect(
      network.tools
        .filter((tool) => !(tool as { toolbox?: string }).toolbox)
        .every((tool) => typeof tool.instructions === "string" && tool.instructions.length > 0),
    ).toBe(true);
    const toolbox = network.tools.find((tool) => tool.name === "list_published_offers") as { toolbox?: string } | undefined;
    expect(toolbox?.toolbox).toBe("list_published_offers");
    const actions = JSON.parse(files["agent-manifest.json"] ?? "{}") as { actions: { version?: number; agentTools: string[] } };
    expect(actions.actions.agentTools).toContain("list_published_offers");
    expect(actions.actions.version).toBe(1);

    const links = JSON.parse(files["links.json"] ?? "{}") as { version: number; networks: Record<string, unknown> };
    expect(links.version).toBe(1);
    expect(Object.keys(links.networks)).toContain("tours_example");
  });

  it("rejects a manifest whose network entry points at a missing file", () => {
    const bundle = buildAgentBundle({
      site: { url: "https://tours.example/", title: "Harbor Tours" },
      capabilities: [],
      publishable: () => false,
    });
    const files = buildOawArtifacts(bundle).files;
    const manifest = JSON.parse(files["agent-manifest.json"] ?? "{}") as {
      networks: Array<{ hocon: string }>;
    };
    manifest.networks[0]!.hocon = "missing.network.json";
    files["agent-manifest.json"] = JSON.stringify(manifest);
    const check = validateOawArtifacts(files);
    expect(check.ok).toBe(false);
    expect(check.issues.join(" ")).toMatch(/missing\.network\.json|network definition/i);
  });

  it("reports potential secrets in generated artifacts", () => {
    const bundle = buildAgentBundle({
      site: { url: "https://tours.example/", title: "Harbor Tours" },
      capabilities: [],
      publishable: () => false,
    });
    const files = buildOawArtifacts(bundle).files;
    files["links.json"] = JSON.stringify({ version: 1, networks: {}, leaked: "AIzaSyA1234567890abcdefghijklmnop" }, null, 2);
    const check = validateOawArtifacts(files);
    expect(check.ok).toBe(false);
    expect(check.issues.some((issue) => /secret/i.test(issue))).toBe(true);
  });

  it("links the listed partners and keeps every other site closed", () => {
    const bundle = buildAgentBundle({
      site: { url: "https://tours.example/", title: "Harbor Tours" },
      capabilities: [],
      publishable: () => false,
    });
    const url = "https://ferry.example/ferry_example";
    const files = buildOawArtifacts(bundle, { partners: [{ name: "ferry", label: "Ferry", url }] }).files;
    expect(validateOawArtifacts(files)).toEqual({ ok: true, issues: [] });
    const manifest = JSON.parse(files["agent-manifest.json"] ?? "{}");
    expect(manifest.allowed_peers).toEqual(["https://ferry.example"]);
    expect(manifest.peer_policy.mode).toBe("closed");
    expect(JSON.parse(files["links.json"] ?? "{}")).toEqual({ version: 1, networks: { tours_example: { ferry: url } } });
    const network = JSON.parse(files["tours_example.network.json"] ?? "{}");
    expect(network.link_labels).toEqual({ [url]: "Ferry" });
    expect(network.tools[0].tools).toEqual(["tours_example_catalog", "list_published_offers", url]);
    expect(network.tools[0].instructions).toContain("ferry_example");
  });

  it("refuses a partner address that is not https or has no network name", () => {
    const bundle = buildAgentBundle({
      site: { url: "https://tours.example/", title: "Harbor Tours" },
      capabilities: [],
      publishable: () => false,
    });
    for (const url of ["http://ferry.example/a", "https://ferry.example/", "ferry"]) {
      expect(() => buildOawArtifacts(bundle, { partners: [{ name: "ferry", label: "Ferry", url }] }), url).toThrow(/partner/i);
    }
  });
});
