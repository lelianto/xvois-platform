import { capabilitySchema, type CapabilityDefinition, type JsonSchema } from "@xvois/compiler";

export interface ValidationIssue {
  path: string;
  message: string;
}

export interface GateResult {
  ok: boolean;
  reasons: string[];
}

/** Zod schema validation for one capability. */
export function validateCapability(input: unknown): { ok: boolean; issues: ValidationIssue[]; value?: CapabilityDefinition } {
  const result = capabilitySchema.safeParse(input);
  if (result.success) return { ok: true, issues: [], value: result.data };
  return {
    ok: false,
    issues: result.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
  };
}

/**
 * Deterministic publish gate. A capability is publishable only when its schema is
 * valid, it is verified, it has test evidence, and risky actions require approval.
 */
export function publishGate(capability: CapabilityDefinition): GateResult {
  const reasons: string[] = [];
  const validation = validateCapability(capability);
  if (!validation.ok) {
    reasons.push(`Schema invalid: ${validation.issues.map((issue) => `${issue.path} ${issue.message}`).join("; ")}`);
  }
  if (capability.status !== "verified") {
    reasons.push(`Status is "${capability.status}", not "verified".`);
  }
  if (!capability.evidence.some((item) => item.type === "test")) {
    reasons.push("No test evidence found. Inferred capabilities cannot be published.");
  }
  if (capability.riskLevel === "high") {
    reasons.push("High-risk capabilities are blocked from automatic publishing.");
  }
  if (capability.riskLevel !== "low" && !capability.permissions.some((permission) => permission.requiresApproval)) {
    reasons.push("Non-low-risk capability must require user approval.");
  }
  if (capability.riskLevel !== "low" && !capability.evidence.some((item) => item.type === "owner")) {
    reasons.push("Non-low-risk capability requires owner confirmation evidence.");
  }
  return { ok: reasons.length === 0, reasons };
}

/** Conservative guard against catastrophic backtracking in untrusted schema patterns. */
export function isSafeRegex(pattern: string): boolean {
  if (!pattern || pattern.length > 200) return false;
  if (/\\[1-9]/.test(pattern)) return false;
  const simplified = pattern.replace(/\\./g, "").replace(/\[[^\]]*\]/g, "");
  if (/\([^()]*[+*][^()]*\)[+*{]/.test(simplified)) return false;
  if (/\([^()]*\{[^}]*\}[^()]*\)[+*{]/.test(simplified)) return false;
  return true;
}

/** Validates OpenAPI/JSON Schema numeric and string constraints beyond basic types. */
export function validateArgumentConstraints(propertySchema: JsonSchema, key: string, value: unknown, issues: string[]): void {
  if (typeof value === "string") {
    if (typeof propertySchema.minLength === "number" && value.length < propertySchema.minLength) {
      issues.push(`Argument ${key} must be at least ${propertySchema.minLength} characters.`);
    }
    if (typeof propertySchema.maxLength === "number" && value.length > propertySchema.maxLength) {
      issues.push(`Argument ${key} must be at most ${propertySchema.maxLength} characters.`);
    }
    if (typeof propertySchema.pattern === "string" && isSafeRegex(propertySchema.pattern)) {
      if (value.length > 1024) {
        issues.push(`Argument ${key} is too long to validate against its pattern.`);
      } else {
        try {
          if (!new RegExp(propertySchema.pattern).test(value)) issues.push(`Argument ${key} does not match the required pattern.`);
        } catch {
          // Invalid patterns from an untrusted schema are ignored.
        }
      }
    }
  }
  if (typeof value === "number") {
    if (typeof propertySchema.minimum === "number" && value < propertySchema.minimum) {
      issues.push(`Argument ${key} must be at least ${propertySchema.minimum}.`);
    }
    if (typeof propertySchema.maximum === "number" && value > propertySchema.maximum) {
      issues.push(`Argument ${key} must be at most ${propertySchema.maximum}.`);
    }
    if (typeof propertySchema.exclusiveMinimum === "number" && value <= propertySchema.exclusiveMinimum) {
      issues.push(`Argument ${key} must be greater than ${propertySchema.exclusiveMinimum}.`);
    }
    if (typeof propertySchema.exclusiveMaximum === "number" && value >= propertySchema.exclusiveMaximum) {
      issues.push(`Argument ${key} must be less than ${propertySchema.exclusiveMaximum}.`);
    }
  }
}

/** Lightweight JSON Schema argument validation for invocation inputs. */
export function validateArguments(schema: JsonSchema, args: unknown): { ok: boolean; issues: string[] } {
  const issues: string[] = [];
  if (schema.type === "object") {
    if (typeof args !== "object" || args === null || Array.isArray(args)) {
      return { ok: false, issues: ["Arguments must be an object."] };
    }
    const record = args as Record<string, unknown>;
    for (const required of schema.required ?? []) {
      if (!(required in record)) issues.push(`Missing required argument: ${required}`);
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(record)) {
        if (!(schema.properties && key in schema.properties)) issues.push(`Unknown argument: ${key}`);
      }
    }
    for (const [key, propertySchema] of Object.entries(schema.properties ?? {})) {
      if (!(key in record)) continue;
      const value = record[key];
      if (propertySchema.type === "string" && typeof value !== "string") issues.push(`Argument ${key} must be a string.`);
      if (propertySchema.type === "number" && (typeof value !== "number" || !Number.isFinite(value)))
        issues.push(`Argument ${key} must be a number.`);
      if (propertySchema.type === "integer" && (typeof value !== "number" || !Number.isInteger(value)))
        issues.push(`Argument ${key} must be an integer.`);
      if (propertySchema.type === "boolean" && typeof value !== "boolean") issues.push(`Argument ${key} must be a boolean.`);
      if (propertySchema.enum && !propertySchema.enum.includes(value))
        issues.push(`Argument ${key} must be one of: ${propertySchema.enum.join(", ")}`);
      validateArgumentConstraints(propertySchema, key, value, issues);
    }
  }
  return { ok: issues.length === 0, issues };
}
