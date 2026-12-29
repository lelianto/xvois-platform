import { createHash } from "node:crypto";
import { XVOIS_VERSION } from "@xvois/shared";
import { logError } from "./log";
import { MCP_SERVERS, MCP_VERSIONS, type McpServerName } from "./mcp-http";

/** The files that tell programs what XVOIS offers and where. Each one follows a public format, named next to it. */

/** Reaches a mailbox. */
const SECURITY_CONTACT = "support@xvois.com";
const DAY_MS = 86_400_000;

export const CONTENT_TYPES = {
  json: "application/json",
  text: "text/plain; charset=utf-8",
  markdown: "text/markdown; charset=utf-8",
  serverCard: "application/mcp-server-card+json",
  aiCatalog: "application/ai-catalog+json",
  apiCatalog: 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"',
} as const;

/** A public file that any page or program may read. An unchanged one is not sent twice. */
export function publicFile(
  request: Request,
  content: object | string,
  type: keyof typeof CONTENT_TYPES,
  options: { maxAge?: number; headers?: Record<string, string> } = {},
): Response {
  const body = typeof content === "string" ? content : JSON.stringify(content, null, 2);
  const etag = `"${createHash("sha256").update(body).digest("hex").slice(0, 32)}"`;
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Expose-Headers": "ETag",
    "Cache-Control": `public, max-age=${options.maxAge ?? 3_600}`,
    ETag: etag,
    ...options.headers,
  };
  const known = request.headers.get("if-none-match")?.split(",") ?? [];
  // A proxy that compresses the answer marks the tag as weak.
  if (known.some((tag) => tag.trim().replace(/^W\//, "") === etag)) return new Response(null, { status: 304, headers });
  return new Response(body, { headers: { ...headers, "Content-Type": CONTENT_TYPES[type] } });
}

export const publicFilePreflight = (): Response =>
  new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
      "Access-Control-Allow-Headers": "Accept, Content-Type, If-None-Match",
      "Access-Control-Max-Age": "3600",
    },
  });

/** MCP Server Card, SEP-2127. Tools are left out on purpose: clients ask the server for them. */
export function serverCard(publicUrl: string, server: McpServerName) {
  const { name, title, description, path } = MCP_SERVERS[server];
  return {
    $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
    name,
    version: XVOIS_VERSION,
    title,
    description,
    websiteUrl: `${publicUrl}/developers`,
    icons: [{ src: `${publicUrl}/icon.png`, mimeType: "image/png", sizes: ["192x192"] }],
    remotes: [{ type: "streamable-http", url: `${publicUrl}${path}`, supportedProtocolVersions: MCP_VERSIONS }],
  };
}

export interface LiveSellers {
  live(): Promise<ReadonlyArray<{ domain: string; name: string }>>;
}

/** The files still work when the sellers cannot be read. Then they name no seller. */
export async function liveSellers(
  sellers: LiveSellers,
  onError: (error: unknown) => void = (error) => logError("a public file has no sellers", error),
): Promise<Array<{ domain: string; name: string }>> {
  try {
    return (await sellers.live()).map(({ domain, name }) => ({ domain, name }));
  } catch (error) {
    onError(error);
    return [];
  }
}

/** AI Catalog 0.9, the release candidate. */
export function aiCatalog(publicUrl: string, sellers: ReadonlyArray<{ domain: string; name: string }>) {
  const { hostname } = new URL(publicUrl);
  const id = (name: string, kind: string) => `urn:air:${hostname}:${name}:${kind}`;
  const card = "application/a2a-agent-card+json";
  return {
    specVersion: "0.9",
    host: {
      displayName: "XVOIS",
      identifier: hostname,
      documentationUrl: `${publicUrl}/developers`,
      logoUrl: `${publicUrl}/icon.png`,
    },
    entries: [
      ...(["sellers", "sites"] as const).map((server) => ({
        identifier: id(server, "mcp"),
        displayName: MCP_SERVERS[server].title,
        description: MCP_SERVERS[server].description,
        type: CONTENT_TYPES.serverCard,
        url: `${publicUrl}${MCP_SERVERS[server].path}/server-card`,
        tags: server === "sellers" ? ["commerce", "prices", "quotes"] : ["commerce", "websites"],
      })),
      {
        identifier: id("quotes", "a2a"),
        displayName: "XVOIS",
        description: "Lists the offers of all sellers and gets signed quotes over A2A.",
        type: card,
        url: `${publicUrl}/.well-known/agent-card.json`,
        tags: ["commerce", "prices", "quotes"],
      },
      {
        identifier: id(BUYER_SKILL.name, "skill"),
        displayName: "Get a price from a seller",
        description: BUYER_SKILL.description,
        type: "application/agent-skills+md",
        url: `${publicUrl}${BUYER_SKILL.path}`,
        tags: ["commerce", "quotes"],
      },
      ...sellers.map(({ domain, name }) => ({
        identifier: id(`agents/${domain}`, "a2a"),
        displayName: name,
        description: `Answers questions about ${domain} from prices and pages that its owner approved.`,
        type: card,
        url: `${publicUrl}/agents/${domain}/agent-card.json`,
        tags: ["commerce", "seller"],
      })),
    ],
  };
}

/** RFC 9727. The OpenAPI file describes all four, and the cards say more about the two protocols. */
export function apiCatalog(publicUrl: string) {
  const link = (path: string, type: string) => [{ href: `${publicUrl}${path}`, type }];
  const api = (path: string, card?: { path: string; type: string }) => ({
    anchor: `${publicUrl}${path}`,
    "service-desc": link("/openapi.json", CONTENT_TYPES.json),
    "service-doc": link("/developers", "text/html"),
    ...(card ? { "service-meta": link(card.path, card.type) } : {}),
    status: link("/api/health", CONTENT_TYPES.json),
  });
  const mcp = ({ path }: { path: string }) => api(path, { path: `${path}/server-card`, type: CONTENT_TYPES.serverCard });
  return {
    linkset: [
      api("/api/quotes"),
      api("/api/v1"),
      api("/a2a", { path: "/.well-known/agent-card.json", type: CONTENT_TYPES.json }),
      mcp(MCP_SERVERS.sellers),
      mcp(MCP_SERVERS.sites),
    ],
  };
}

/** RFC 9727 asks for this header, also in the answer to HEAD. */
export const API_CATALOG_LINK = '</.well-known/api-catalog>; rel="api-catalog"';

/** RFC 9116. The date moves with each day that XVOIS still answers, so the file never runs out while it is served. */
export function securityTxt(publicUrl: string, now = Date.now()): string {
  const expires = new Date(Math.floor(now / DAY_MS) * DAY_MS + 180 * DAY_MS).toISOString().replace(".000Z", "Z");
  return [
    `Contact: mailto:${SECURITY_CONTACT}`,
    `Expires: ${expires}`,
    "Preferred-Languages: en, id",
    `Canonical: ${publicUrl}/.well-known/security.txt`,
    "",
  ].join("\n");
}

export const BUYER_SKILL = {
  name: "get-seller-price",
  path: "/.well-known/agent-skills/get-seller-price/SKILL.md",
  description:
    "Find a seller at XVOIS, ask about approved prices, and get a quote that the seller signed. Use it when a person wants to know what a product, plan or service costs, compare the offers of a seller, or needs a price that can be checked.",
} as const;

/** Agent Skills discovery 0.2.0. The digest is of the exact bytes that the address gives. */
export function skillsIndex(skill: string) {
  return {
    $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
    skills: [
      {
        name: BUYER_SKILL.name,
        type: "skill-md",
        description: BUYER_SKILL.description,
        url: BUYER_SKILL.path,
        digest: `sha256:${createHash("sha256").update(skill, "utf8").digest("hex")}`,
      },
    ],
  };
}

/** Schema.org data for search engines and assistants that read the home page. Only what the page itself says. */
export function siteJsonLd(publicUrl: string, description: string): string {
  const organization = { "@id": `${publicUrl}/#organization` };
  const graph = [
    {
      "@type": "Organization",
      ...organization,
      name: "XVOIS",
      url: `${publicUrl}/`,
      logo: `${publicUrl}/icon.png`,
    },
    {
      "@type": "WebSite",
      "@id": `${publicUrl}/#website`,
      name: "XVOIS",
      url: `${publicUrl}/`,
      description,
      inLanguage: "en",
      publisher: organization,
      potentialAction: {
        "@type": "SearchAction",
        target: { "@type": "EntryPoint", urlTemplate: `${publicUrl}/search?q={search_term_string}` },
        "query-input": "required name=search_term_string",
      },
    },
    {
      "@type": "WebAPI",
      name: "XVOIS API",
      description: "Find sellers and get signed quotes over MCP, A2A or HTTP.",
      url: `${publicUrl}/openapi.json`,
      documentation: `${publicUrl}/developers`,
      provider: organization,
    },
  ];
  // `<` could end the script element.
  return JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replaceAll("<", "\\u003c");
}
