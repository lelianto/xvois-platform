import type { AgentBundle, CapabilityDefinition } from "@xvois/compiler";

/** The only A2A version XVOIS speaks as a server or a client. */
export const A2A_VERSION = "1.0";
export const A2A_VERSION_HEADER = "a2a-version";
export const A2A_CARD_PATH = "/.well-known/agent-card.json";
export const A2A_ENDPOINT_PATH = "/a2a";
export const A2A_JSON = "application/json";

/** JSON-RPC and A2A 1.0 error codes. -32000 is the JSON-RPC server range, used for access and availability. */
export const A2A_ERROR = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  rejected: -32000,
  taskNotFound: -32001,
  taskNotCancelable: -32002,
  pushNotSupported: -32003,
  unsupportedOperation: -32004,
  contentTypeNotSupported: -32005,
  versionNotSupported: -32009,
} as const;

export const A2A_TASK_STATES = [
  "TASK_STATE_SUBMITTED",
  "TASK_STATE_WORKING",
  "TASK_STATE_COMPLETED",
  "TASK_STATE_FAILED",
  "TASK_STATE_CANCELED",
  "TASK_STATE_INPUT_REQUIRED",
  "TASK_STATE_REJECTED",
  "TASK_STATE_AUTH_REQUIRED",
] as const;
export type A2aTaskState = (typeof A2A_TASK_STATES)[number];

export type A2aRole = "ROLE_USER" | "ROLE_AGENT";

/** A part carries exactly one of `text`, `data`, `raw`, or `url`. */
export interface A2aPart {
  text?: string;
  data?: unknown;
  /** Base64 file content. */
  raw?: string;
  url?: string;
  mediaType?: string;
  filename?: string;
  metadata?: Record<string, unknown>;
}

export interface A2aMessage {
  messageId: string;
  role: A2aRole;
  parts: A2aPart[];
  taskId?: string;
  contextId?: string;
  metadata?: Record<string, unknown>;
}

export interface A2aTaskStatus {
  state: A2aTaskState;
  timestamp?: string;
  message?: A2aMessage;
}

export interface A2aArtifact {
  artifactId: string;
  name?: string;
  parts: A2aPart[];
  metadata?: Record<string, unknown>;
}

export interface A2aTask {
  id: string;
  contextId?: string;
  status: A2aTaskStatus;
  artifacts?: A2aArtifact[];
  metadata?: Record<string, unknown>;
}

export interface A2AAgentSkill {
  id: string;
  name: string;
  description: string;
  tags: string[];
  examples?: string[];
}

export interface A2AAgentInterface {
  url: string;
  protocolBinding: string;
  protocolVersion: string;
  tenant?: string;
}

export interface A2AAgentCard {
  name: string;
  description: string;
  version: string;
  supportedInterfaces: A2AAgentInterface[];
  capabilities: { streaming?: boolean; pushNotifications?: boolean; extendedAgentCard?: boolean };
  securitySchemes?: Record<string, unknown>;
  securityRequirements?: Array<{ schemes: Record<string, { list: string[] }> }>;
  defaultInputModes: string[];
  defaultOutputModes: string[];
  skills: A2AAgentSkill[];
}

export interface AgentCardInput {
  name: string;
  description: string;
  version: string;
  /** Absolute address of the JSON-RPC endpoint. */
  endpointUrl: string;
  skills: A2AAgentSkill[];
  /** The endpoint also takes a plain text message. */
  acceptsText?: boolean;
  /** Declares `Authorization: Bearer <key>` on the endpoint. */
  bearerAuth?: { description?: string };
}

/** Builds an A2A 1.0 card for one JSON-RPC endpoint. */
export function buildAgentCard(input: AgentCardInput): A2AAgentCard {
  return {
    name: input.name,
    description: input.description,
    version: input.version,
    supportedInterfaces: [{ url: input.endpointUrl, protocolBinding: "JSONRPC", protocolVersion: A2A_VERSION }],
    capabilities: { streaming: false, pushNotifications: false, extendedAgentCard: false },
    ...(input.bearerAuth
      ? {
          securitySchemes: { bearer: { httpAuthSecurityScheme: { scheme: "bearer", ...input.bearerAuth } } },
          securityRequirements: [{ schemes: { bearer: { list: [] } } }],
        }
      : {}),
    defaultInputModes: input.acceptsText ? ["text/plain", A2A_JSON] : [A2A_JSON],
    defaultOutputModes: [A2A_JSON, "text/plain"],
    skills: input.skills,
  };
}

/** The A2A server runs published reads only. Other kinds stay out of the card and are refused. */
export function isA2aRunnable(capability: CapabilityDefinition): boolean {
  return capability.invocation.kind === "read_page" || capability.invocation.kind === "api_read";
}

function exampleRequest(capability: CapabilityDefinition): string {
  const required = capability.inputSchema.required ?? [];
  return JSON.stringify({ action: capability.id, arguments: Object.fromEntries(required.map((name) => [name, `<${name}>`])) });
}

/**
 * Builds the card for a bundle's published read skills. Without `endpointUrl` it names `/a2a` on the
 * site itself, for the static copy of the card in the bundle.
 */
export function buildA2aAgentCard(
  bundle: AgentBundle,
  options: { endpointUrl?: string; bearerAuth?: AgentCardInput["bearerAuth"] } = {},
): A2AAgentCard {
  return buildAgentCard({
    name: bundle.networkName,
    description: `Agent capabilities for ${bundle.site.title || bundle.site.url}.`,
    version: bundle.bundleVersion,
    endpointUrl: options.endpointUrl ?? new URL(A2A_ENDPOINT_PATH, bundle.site.url).toString(),
    ...(options.bearerAuth ? { bearerAuth: options.bearerAuth } : {}),
    skills: bundle.capabilities.filter(isA2aRunnable).map((capability) => ({
      id: capability.id,
      name: capability.name,
      description: capability.description,
      tags: [capability.source.adapter, capability.invocation.kind],
      examples: [exampleRequest(capability)],
    })),
  });
}
