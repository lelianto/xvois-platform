import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { CapabilityDefinition } from "@xvois/compiler";
import { canonicalStringify } from "./canonical.js";

export { canonicalStringify } from "./canonical.js";

export interface ActionInputLimit {
  minimum?: number;
  maximum?: number;
  maxLength?: number;
}

export interface ActionPolicy {
  requiresApproval?: boolean;
  consentTtlSeconds?: number;
  maxAttempts?: number;
  inputLimits?: Record<string, ActionInputLimit>;
}

export interface ResolvedActionPolicy {
  requiresApproval: boolean;
  consentTtlSeconds: number;
  maxAttempts: number;
  inputLimits: Record<string, ActionInputLimit>;
}

export const DEFAULT_ACTION_POLICY = {
  requiresApproval: true,
  consentTtlSeconds: 300,
  maxAttempts: 1,
} as const;

export function resolveActionPolicy(policy?: ActionPolicy | null): ResolvedActionPolicy {
  return {
    requiresApproval: policy?.requiresApproval ?? DEFAULT_ACTION_POLICY.requiresApproval,
    consentTtlSeconds: Math.max(1, Math.min(3600, Math.floor(policy?.consentTtlSeconds ?? DEFAULT_ACTION_POLICY.consentTtlSeconds))),
    maxAttempts: Math.max(1, Math.min(5, Math.floor(policy?.maxAttempts ?? DEFAULT_ACTION_POLICY.maxAttempts))),
    inputLimits: { ...(policy?.inputLimits ?? {}) },
  };
}

export interface ActionPolicyDecision {
  allowed: boolean;
  requiresApproval: boolean;
  reasons: string[];
}

/** Deterministic policy check before an action is queued or executed. */
export function evaluateActionPolicy(capability: CapabilityDefinition, args: unknown, policy?: ActionPolicy | null): ActionPolicyDecision {
  const resolved = resolveActionPolicy(policy);
  const reasons: string[] = [];
  if (capability.invocation.kind !== "site_action") {
    reasons.push(`Capability "${capability.id}" is not a site_action capability.`);
  }
  if (capability.riskLevel === "high") {
    reasons.push(`High-risk capability "${capability.id}" cannot be executed remotely.`);
  }
  if (args && typeof args === "object" && !Array.isArray(args)) {
    const record = args as Record<string, unknown>;
    for (const [key, limit] of Object.entries(resolved.inputLimits)) {
      if (!(key in record)) continue;
      const value = record[key];
      if (typeof value === "number") {
        if (typeof limit.minimum === "number" && value < limit.minimum) {
          reasons.push(`Argument ${key} must be at least ${limit.minimum}.`);
        }
        if (typeof limit.maximum === "number" && value > limit.maximum) {
          reasons.push(`Argument ${key} must be at most ${limit.maximum}.`);
        }
      }
      if (typeof value === "string" && typeof limit.maxLength === "number" && value.length > limit.maxLength) {
        reasons.push(`Argument ${key} must be at most ${limit.maxLength} characters.`);
      }
    }
  }
  const requiresApproval =
    resolved.requiresApproval || capability.riskLevel !== "low" || capability.permissions.some((permission) => permission.requiresApproval);
  return { allowed: reasons.length === 0, requiresApproval, reasons };
}

export function hashActionArguments(args: unknown): string {
  return createHash("sha256")
    .update(canonicalStringify(args ?? null), "utf8")
    .digest("hex");
}

export interface ActionConsentPayload {
  consentId: string;
  workspaceId: string;
  taskId: string;
  stepIndex: number;
  capabilityId: string;
  capabilityVersion: string;
  capabilityFingerprint: string;
  argsHash: string;
  issuedAt: string;
  expiresAt: string;
  actor: string;
}

export function signActionConsent(payload: ActionConsentPayload, secret: string): string {
  if (!secret) throw new Error("Consent signing secret is required.");
  const body = Buffer.from(canonicalStringify(payload), "utf8").toString("base64url");
  const signature = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${signature}`;
}

export interface VerifyActionConsentOptions {
  secret: string;
  now: string;
  expected?: Partial<ActionConsentPayload>;
}

export interface VerifiedActionConsent {
  valid: boolean;
  reasons: string[];
  payload?: ActionConsentPayload;
}

const PAYLOAD_FIELDS: ReadonlyArray<keyof ActionConsentPayload> = [
  "consentId",
  "workspaceId",
  "taskId",
  "stepIndex",
  "capabilityId",
  "capabilityVersion",
  "capabilityFingerprint",
  "argsHash",
  "issuedAt",
  "expiresAt",
  "actor",
];

function isConsentPayload(value: unknown): value is ActionConsentPayload {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.consentId === "string" &&
    typeof record.workspaceId === "string" &&
    typeof record.taskId === "string" &&
    typeof record.stepIndex === "number" &&
    Number.isInteger(record.stepIndex) &&
    typeof record.capabilityId === "string" &&
    typeof record.capabilityVersion === "string" &&
    typeof record.capabilityFingerprint === "string" &&
    typeof record.argsHash === "string" &&
    typeof record.issuedAt === "string" &&
    typeof record.expiresAt === "string" &&
    typeof record.actor === "string"
  );
}

export function verifyActionConsentToken(token: string, options: VerifyActionConsentOptions): VerifiedActionConsent {
  const reasons: string[] = [];
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { valid: false, reasons: ["Consent token is malformed."] };
  }
  const [body, signature] = parts;
  let expectedSignature: Buffer;
  let actualSignature: Buffer;
  try {
    expectedSignature = Buffer.from(createHmac("sha256", options.secret).update(body).digest("base64url"), "utf8");
    actualSignature = Buffer.from(signature, "utf8");
  } catch {
    return { valid: false, reasons: ["Consent token signature is invalid."] };
  }
  if (expectedSignature.length !== actualSignature.length || !timingSafeEqual(expectedSignature, actualSignature)) {
    return { valid: false, reasons: ["Consent token signature is invalid."] };
  }
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as unknown;
  } catch {
    return { valid: false, reasons: ["Consent token payload is invalid."] };
  }
  if (!isConsentPayload(payload)) {
    return { valid: false, reasons: ["Consent token payload is malformed."] };
  }
  if (options.expected) {
    for (const field of PAYLOAD_FIELDS) {
      const expectedValue = options.expected[field];
      if (expectedValue !== undefined && payload[field] !== expectedValue) {
        reasons.push(`Consent token ${field} does not match.`);
      }
    }
  }
  const nowMs = Date.parse(options.now);
  const issuedMs = Date.parse(payload.issuedAt);
  const expiresMs = Date.parse(payload.expiresAt);
  if (!Number.isFinite(nowMs) || !Number.isFinite(issuedMs) || !Number.isFinite(expiresMs)) {
    reasons.push("Consent token timestamps are invalid.");
  } else {
    if (issuedMs > nowMs) reasons.push("Consent token was issued in the future.");
    if (expiresMs <= nowMs) reasons.push("Consent token has expired.");
  }
  return { valid: reasons.length === 0, reasons, payload };
}
