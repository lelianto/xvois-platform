import { z } from "zod";

/** Minimal recursive JSON Schema type used for capability inputs and outputs. */
export interface JsonSchema {
  type?: string | string[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: unknown[];
  additionalProperties?: boolean | JsonSchema;
  [key: string]: unknown;
}

export const jsonSchemaSchema: z.ZodType<JsonSchema> = z.lazy(() =>
  z
    .object({
      type: z.union([z.string(), z.array(z.string())]).optional(),
      description: z.string().optional(),
      properties: z.record(z.string(), jsonSchemaSchema).optional(),
      required: z.array(z.string()).optional(),
      items: jsonSchemaSchema.optional(),
      enum: z.array(z.unknown()).optional(),
      additionalProperties: z.union([z.boolean(), jsonSchemaSchema]).optional(),
    })
    .passthrough(),
);

export const capabilityStatuses = ["discovered", "draft", "owner_confirmed", "testing", "verified", "disabled", "needs_review"] as const;
export type CapabilityStatus = (typeof capabilityStatuses)[number];
export const capabilityStatusSchema = z.enum(capabilityStatuses);

export const IR_VERSION = "0.3.0";
export const SUPPORTED_IR_VERSIONS = ["0.2.0", "0.3.0"] as const;

export const invocationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("read_page"), pageUrl: z.string().url() }),
  z.object({ kind: z.literal("navigate"), pageUrl: z.string().url() }),
  z.object({ kind: z.literal("site_action"), actionName: z.string().min(1), method: z.enum(["GET", "POST"]).default("GET") }),
  z.object({ kind: z.literal("api_read"), url: z.string().url(), method: z.literal("GET").default("GET") }),
  z.object({ kind: z.literal("a2a_skill"), agentCardUrl: z.string().url(), skillId: z.string().min(1) }),
  z.object({ kind: z.literal("quote"), offerId: z.string().min(1) }),
]);
export type InvocationDefinition = z.infer<typeof invocationSchema>;

export const evidenceSchema = z.object({
  type: z.enum(["page", "dom", "test", "owner", "source"]),
  url: z.string().url().optional(),
  locator: z.string().optional(),
  note: z.string(),
  observedAt: z.string().datetime(),
});
export type EvidenceReference = z.infer<typeof evidenceSchema>;

export const permissionSchema = z.object({
  scope: z.string().min(1),
  reason: z.string().min(1),
  requiresApproval: z.boolean().default(false),
});
export type PermissionRequirement = z.infer<typeof permissionSchema>;

export const riskLevelSchema = z.enum(["low", "medium", "high"]);
export type RiskLevel = z.infer<typeof riskLevelSchema>;

/** Where a capability came from: adapter name, source URL, and optional note. */
export const provenanceSchema = z.object({
  adapter: z.string().min(1),
  url: z.string().url(),
  note: z.string().optional(),
});
export type Provenance = z.infer<typeof provenanceSchema>;

/** Reference to the execution adapter that can run this capability. */
export const executionSchema = z.object({
  adapter: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
});
export type ExecutionReference = z.infer<typeof executionSchema>;

/** How a caller can prove that an invocation produced the right result. */
export const verificationSchema = z.object({
  strategy: z.enum(["read_text", "navigation_list", "api_probe", "manual_review"]),
  description: z.string().min(1),
});
export type VerificationStrategy = z.infer<typeof verificationSchema>;

export const capabilitySchema = z.object({
  irVersion: z.enum(SUPPORTED_IR_VERSIONS),
  id: z
    .string()
    .regex(/^[a-z][a-z0-9_]*$/)
    .max(64),
  name: z.string().min(1),
  description: z.string().min(1),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  inputSchema: jsonSchemaSchema,
  outputSchema: jsonSchemaSchema,
  invocation: invocationSchema,
  preconditions: z.array(z.string()),
  permissions: z.array(permissionSchema),
  riskLevel: riskLevelSchema,
  evidence: z.array(evidenceSchema),
  source: provenanceSchema,
  confidence: z.number().min(0).max(1),
  execution: executionSchema,
  verification: verificationSchema,
  status: capabilityStatusSchema,
});
export type CapabilityDefinition = z.infer<typeof capabilitySchema>;

const allowedTransitions: Record<CapabilityStatus, CapabilityStatus[]> = {
  discovered: ["draft", "disabled", "needs_review"],
  draft: ["owner_confirmed", "testing", "needs_review", "disabled"],
  owner_confirmed: ["testing", "needs_review", "disabled"],
  testing: ["verified", "needs_review", "disabled"],
  verified: ["needs_review", "disabled"],
  disabled: ["draft"],
  needs_review: ["draft", "disabled"],
};

export function canTransition(from: CapabilityStatus, to: CapabilityStatus): boolean {
  return allowedTransitions[from].includes(to);
}

/** Status changes go through this function so inferred capabilities can never skip verification. */
export function transitionStatus(capability: CapabilityDefinition, to: CapabilityStatus): CapabilityDefinition {
  if (!canTransition(capability.status, to)) {
    throw new Error(`Invalid capability status transition: ${capability.status} -> ${to}`);
  }
  return { ...capability, status: to };
}

export function parseCapability(input: unknown): CapabilityDefinition {
  return capabilitySchema.parse(input);
}
