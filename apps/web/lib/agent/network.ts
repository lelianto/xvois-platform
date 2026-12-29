/** Reads published agent files. Everything here is data from the network, so every field is checked before use. */

export class AgentError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AgentError";
  }
}

export interface PartnerRef {
  url: string;
  origin: string;
  host: string;
  /** Folder that holds the partner's agent-manifest.json. */
  base: string;
  networkName: string;
  label: string;
}

export interface ToolRef {
  kind: "agent" | "toolbox" | "partner";
  name: string;
  partner?: PartnerRef;
}

export interface AgentSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  instructions?: string;
  toolbox?: string;
  tools: ToolRef[];
}

export interface AgentNetwork {
  name: string;
  frontMan: string;
  agents: Map<string, AgentSpec>;
}

export interface NetworkEntry {
  name: string;
  frontMan: string;
  file: string;
}

const REQUEST_SCHEMA = { type: "object", properties: { request: { type: "string" } }, required: ["request"] };
const MAX_AGENTS = 50;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A name every model provider accepts as a tool name. */
export function toolName(name: string): string {
  return (
    name
      .replace(/[^A-Za-z0-9_]/g, "_")
      .replace(/^_+/, "")
      .slice(0, 60) || "tool"
  );
}

export function parsePartnerRef(value: string, label?: string): PartnerRef {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new AgentError("INVALID_PARTNER", `"${value}" is not a full partner address.`);
  }
  const networkName = decodeURIComponent(url.pathname.split("/").pop() ?? "");
  if (url.protocol !== "https:" || url.username || url.password || !networkName) {
    throw new AgentError("INVALID_PARTNER", "A partner address must use https and end in a network name.");
  }
  return {
    url: url.href,
    origin: url.origin,
    host: url.host,
    base: new URL("./", url).href,
    networkName,
    label: label?.trim() || url.host,
  };
}

/** Finds the network with exactly this name. It never falls back to another published network. */
export function selectNetwork(manifest: unknown, name: string): NetworkEntry {
  const networks = isRecord(manifest) && Array.isArray(manifest.networks) ? manifest.networks : [];
  const entry = networks.find((item): item is Record<string, unknown> => isRecord(item) && item.name === name);
  if (!entry || typeof entry.front_man !== "string" || typeof entry.hocon !== "string") {
    throw new AgentError("NETWORK_NOT_FOUND", `The site does not list "${name}" as an agent network.`);
  }
  return { name, frontMan: entry.front_man, file: entry.hocon };
}

export interface ParseNetworkOptions {
  name: string;
  frontMan: string;
  /** Partner names bound in the site's links.json. */
  links?: Record<string, string>;
}

/** Checks a network before any model call. Tools this page cannot run are left out, so no agent is offered them. */
export function parseNetwork(raw: unknown, options: ParseNetworkOptions): AgentNetwork {
  const invalid = (message: string) => new AgentError("INVALID_NETWORK", `The agent network "${options.name}" is not valid: ${message}`);
  const entries = isRecord(raw) && Array.isArray(raw.tools) ? raw.tools.filter(isRecord) : [];
  if (entries.length === 0) throw invalid("it has no agents.");
  if (entries.length > MAX_AGENTS) throw invalid(`it has more than ${MAX_AGENTS} agents.`);
  const labels = isRecord(raw) && isRecord(raw.link_labels) ? raw.link_labels : {};

  const byName = new Map<string, Record<string, unknown>>();
  for (const entry of entries) {
    if (typeof entry.name !== "string" || !entry.name) throw invalid("an agent has no name.");
    if (byName.has(entry.name)) throw invalid(`"${entry.name}" is listed more than once.`);
    byName.set(entry.name, entry);
  }

  const resolveTool = (ref: unknown): ToolRef | null => {
    if (typeof ref !== "string") return null; // An MCP server. This page does not contact any.
    const local = byName.get(ref);
    if (local) {
      if (typeof local.toolbox === "string") return { kind: "toolbox", name: local.name as string };
      return typeof local.instructions === "string" ? { kind: "agent", name: local.name as string } : null;
    }
    const address = Object.hasOwn(options.links ?? {}, ref) ? options.links?.[ref] : ref;
    if (!address || !/^https?:\/\//.test(address)) throw invalid(`it refers to "${ref}", which does not exist.`);
    const label = labels[address] ?? labels[ref];
    const partner = parsePartnerRef(address, typeof label === "string" ? label : undefined);
    return { kind: "partner", name: toolName(partner.networkName), partner };
  };

  const agents = new Map<string, AgentSpec>();
  for (const [name, entry] of byName) {
    const definition = isRecord(entry.function) ? entry.function : {};
    agents.set(name, {
      name,
      description: typeof definition.description === "string" ? definition.description.slice(0, 500) : name,
      parameters: isRecord(definition.parameters) ? definition.parameters : REQUEST_SCHEMA,
      ...(typeof entry.instructions === "string" ? { instructions: entry.instructions } : {}),
      ...(typeof entry.toolbox === "string" ? { toolbox: entry.toolbox } : {}),
      tools: (Array.isArray(entry.tools) ? entry.tools : []).map(resolveTool).filter((tool) => tool !== null),
    });
  }
  if (!agents.get(options.frontMan)?.instructions)
    throw invalid(`the front agent "${options.frontMan}" is missing or has no instructions.`);
  return { name: options.name, frontMan: options.frontMan, agents };
}
