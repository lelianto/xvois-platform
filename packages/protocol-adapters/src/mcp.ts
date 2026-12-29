import type { AgentBundle, CapabilityDefinition } from "@xvois/compiler";

export interface McpToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface McpToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: unknown;
  outputSchema?: unknown;
  annotations: McpToolAnnotations;
}

export interface McpToolManifest {
  server: { name: string; version: string };
  tools: McpToolDefinition[];
}

function annotationsFor(capability: CapabilityDefinition): McpToolAnnotations {
  const readOnly = capability.invocation.kind === "read_page" || capability.invocation.kind === "api_read";
  const idempotent = readOnly || (capability.invocation.kind === "site_action" && capability.invocation.method === "GET");
  return {
    readOnlyHint: readOnly,
    destructiveHint: capability.riskLevel === "high",
    idempotentHint: idempotent,
    openWorldHint: true,
  };
}

function isRunnable(capability: CapabilityDefinition): boolean {
  return capability.invocation.kind === "read_page" || capability.invocation.kind === "api_read";
}

/**
 * Builds portable MCP tool descriptors from published capabilities.
 * Kinds the runtime cannot execute are never advertised as callable tools.
 */
export function buildMcpTools(capabilities: CapabilityDefinition[]): McpToolDefinition[] {
  return capabilities.filter(isRunnable).map((capability) => ({
    name: capability.id,
    title: capability.name,
    description: capability.description,
    inputSchema: capability.inputSchema,
    ...(capability.invocation.kind === "read_page" ? { outputSchema: capability.outputSchema } : {}),
    annotations: annotationsFor(capability),
  }));
}

/** Builds a portable MCP tool manifest from published capabilities. */
export function buildMcpToolManifest(bundle: AgentBundle): McpToolManifest {
  return {
    server: { name: bundle.networkName, version: bundle.bundleVersion },
    tools: buildMcpTools(bundle.capabilities),
  };
}
