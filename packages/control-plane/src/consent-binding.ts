import { createHash } from "node:crypto";
import { redactSecrets } from "@xvois/shared";
import { canonicalStringify, capabilityFingerprint, type ResolvedActionPolicy } from "@xvois/trust";
import type { ActionHandlerRecord, CapabilityDefinition, ConsentBinding } from "./types.js";

function hash(value: unknown): string {
  return createHash("sha256").update(canonicalStringify(value), "utf8").digest("hex");
}

/**
 * Hash of where an action goes: handler id, method, URL and headers. Header values that look like secrets are
 * replaced before hashing, so a hash never helps to guess one and rotating a secret keeps open consents valid.
 */
export function hashHandler(handler: ActionHandlerRecord): string {
  const headers = Object.fromEntries(Object.entries(handler.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]));
  return hash({
    id: handler.id,
    method: handler.method,
    url: handler.url,
    headers: redactSecrets(headers),
    authHeader: handler.authHeader?.toLowerCase() ?? null,
    authEnv: handler.authEnv ?? null,
  });
}

/** Everything besides the arguments that the owner's decision depends on. */
export function bindConsent(handler: ActionHandlerRecord, capability: CapabilityDefinition, policy: ResolvedActionPolicy): ConsentBinding {
  return {
    handlerHash: hashHandler(handler),
    capabilityFingerprint: capabilityFingerprint(capability),
    policyHash: hash(policy),
    policy: structuredClone(policy),
  };
}

/** Names what changed since consent was requested. A consent without a binding always counts as changed. */
export function bindingChanges(before: ConsentBinding | undefined, now: ConsentBinding): string[] {
  const changes: string[] = [];
  if (before?.handlerHash !== now.handlerHash) changes.push("handler");
  if (before?.capabilityFingerprint !== now.capabilityFingerprint) changes.push("capability");
  if (before?.policyHash !== now.policyHash) changes.push("policy");
  return changes;
}
