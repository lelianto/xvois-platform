import type { CapabilityDefinition } from "@xvois/compiler";

export interface PermissionRequest {
  capability: CapabilityDefinition;
  grantedScopes: string[];
  userConfirmed: boolean;
}

export interface PermissionDecision {
  allowed: boolean;
  requiresApproval: boolean;
  reasons: string[];
}

/**
 * Deterministic permission check. No model output can change this result.
 * - All required scopes must be granted.
 * - Any capability that requires approval, or is medium/high risk, needs explicit user confirmation.
 */
export function evaluatePermission(request: PermissionRequest): PermissionDecision {
  const reasons: string[] = [];
  const granted = new Set(request.grantedScopes);
  const missingScopes = request.capability.permissions.map((permission) => permission.scope).filter((scope) => !granted.has(scope));
  if (missingScopes.length > 0) {
    reasons.push(`Missing scopes: ${missingScopes.join(", ")}`);
  }
  const needsApproval =
    request.capability.riskLevel !== "low" || request.capability.permissions.some((permission) => permission.requiresApproval);
  if (needsApproval && !request.userConfirmed) {
    reasons.push("User confirmation is required before this action runs.");
  }
  return {
    allowed: reasons.length === 0,
    requiresApproval: needsApproval && !request.userConfirmed,
    reasons,
  };
}
