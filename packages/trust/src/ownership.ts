import { createHash, randomBytes } from "node:crypto";
import { transitionStatus, type CapabilityDefinition, type EvidenceReference } from "@xvois/compiler";
import { XvoisError } from "@xvois/shared";
import {
  checkDnsProof,
  checkFileProof,
  DNS_VERIFICATION_LABEL,
  DNS_VERIFICATION_PREFIX,
  DOMAIN_VERIFICATION_PATH,
  DOMAIN_VERIFICATION_PREFIX,
  parseVerifiableSite,
  type FetchText,
  type ProofResult,
  type TxtLookup,
} from "./domain-proof.js";

/** The ways that the terminal and the local control plane offer. */
export type TokenVerificationMethod = "well-known" | "dns-txt";
/** `html-meta` is a tag in the head of the home page. Only `SiteClaims` checks it. */
export type DomainVerificationMethod = TokenVerificationMethod | "html-meta";
export const DOMAIN_VERIFICATION_METHODS = ["html-meta", "dns-txt", "well-known"] as const satisfies readonly DomainVerificationMethod[];

export const isDomainVerificationMethod = (method: unknown): method is DomainVerificationMethod =>
  DOMAIN_VERIFICATION_METHODS.some((known) => known === method);

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const TOKEN_HASH_PATTERN = /^[0-9a-f]{64}$/;

export interface DomainChallenge {
  domain: string;
  method: TokenVerificationMethod;
  token: string;
  wellKnownPath: string;
  wellKnownContent: string;
  dnsRecordName: string;
  dnsRecordValue: string;
}

export interface DomainVerificationRecord {
  domain: string;
  method: DomainVerificationMethod;
  tokenHash: string;
  verifiedAt: string;
}

export interface OwnerApproval {
  capabilityId: string;
  capabilityVersion: string;
  capabilityFingerprint: string;
  domain: string;
  owner: string;
  approvedAt: string;
  expiresAt?: string;
  requiresApproval: boolean;
  note?: string;
}

export interface OwnerApprovalCheck {
  valid: boolean;
  reasons: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Extracts the normalized hostname from an http(s) site URL. */
export function parseSiteDomain(rawUrl: string): string {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new XvoisError("INVALID_URL", `Not a valid URL: ${rawUrl}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new XvoisError("INVALID_URL", `Site URL must use http or https: ${url.protocol}`);
  }
  const domain = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!domain) throw new XvoisError("INVALID_URL", `Site URL has no hostname: ${rawUrl}`);
  return domain;
}

export function validateVerificationToken(token: string): boolean {
  return TOKEN_PATTERN.test(token);
}

export function hashVerificationToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function createDomainChallenge(
  siteUrl: string,
  options: { method?: TokenVerificationMethod; token?: string } = {},
): DomainChallenge {
  const { host: domain, domain: claimed } = parseVerifiableSite(siteUrl, { allowLoopback: true });
  const method = options.method ?? "well-known";
  const token = options.token ?? randomBytes(24).toString("hex");
  if (!validateVerificationToken(token)) {
    throw new XvoisError("CONFIG_ERROR", "Verification token must be 16-128 characters of letters, digits, underscore, or hyphen.");
  }
  return {
    domain,
    method,
    token,
    wellKnownPath: DOMAIN_VERIFICATION_PATH,
    wellKnownContent: `${DOMAIN_VERIFICATION_PREFIX}${token}`,
    // A record on the domain also covers its `www.` address.
    dnsRecordName: `${DNS_VERIFICATION_LABEL}.${claimed}`,
    dnsRecordValue: `${DNS_VERIFICATION_PREFIX}${token}`,
  };
}

export function parseDomainVerificationRecord(input: unknown): DomainVerificationRecord {
  if (!isRecord(input)) throw new XvoisError("DOMAIN_VERIFICATION_FAILED", "Invalid domain verification record.");
  const { domain, method, tokenHash, verifiedAt } = input;
  if (typeof domain !== "string" || domain.trim() === "") {
    throw new XvoisError("DOMAIN_VERIFICATION_FAILED", "Invalid domain verification record: domain is missing.");
  }
  if (!isDomainVerificationMethod(method)) {
    throw new XvoisError("DOMAIN_VERIFICATION_FAILED", "Invalid domain verification record: method is unsupported.");
  }
  if (typeof tokenHash !== "string" || !TOKEN_HASH_PATTERN.test(tokenHash)) {
    throw new XvoisError("DOMAIN_VERIFICATION_FAILED", "Invalid domain verification record: token hash is malformed.");
  }
  if (typeof verifiedAt !== "string" || !Number.isFinite(Date.parse(verifiedAt))) {
    throw new XvoisError("DOMAIN_VERIFICATION_FAILED", "Invalid domain verification record: verifiedAt is malformed.");
  }
  return { domain: domain.trim().toLowerCase(), method, tokenHash, verifiedAt };
}

/*
 * These two check one token once. They do not know whose token it is, and a token is public as soon as it is in DNS.
 * A service with more than one account must create the token itself: see `SiteClaims`.
 */

export interface WellKnownDomainInput {
  siteUrl: string;
  token: string;
  now?: string;
  /** Only for local development and tests. Never enable in production. */
  allowLoopback?: boolean;
  fetchText: FetchText;
}

function proven(
  result: ProofResult,
  record: Omit<DomainVerificationRecord, "tokenHash" | "verifiedAt">,
  input: { token: string; now?: string },
) {
  if (result.state !== "present") throw new XvoisError("DOMAIN_VERIFICATION_FAILED", result.message, { problem: result.problem });
  return { ...record, tokenHash: hashVerificationToken(input.token), verifiedAt: input.now ?? new Date().toISOString() };
}

function requireToken(token: string): void {
  if (!validateVerificationToken(token)) throw new XvoisError("DOMAIN_VERIFICATION_FAILED", "Verification token format is invalid.");
}

export async function verifyWellKnownDomain(input: WellKnownDomainInput): Promise<DomainVerificationRecord> {
  requireToken(input.token);
  const { host, origin } = parseVerifiableSite(input.siteUrl, input);
  return proven(await checkFileProof(origin, input.token, input.fetchText), { domain: host, method: "well-known" }, input);
}

export interface DnsTxtDomainInput {
  siteUrl: string;
  token: string;
  now?: string;
  lookupTxt: TxtLookup;
}

export async function verifyDnsTxtDomain(input: DnsTxtDomainInput): Promise<DomainVerificationRecord> {
  requireToken(input.token);
  const { host, domain } = parseVerifiableSite(input.siteUrl);
  return proven(await checkDnsProof(domain, input.token, input.lookupTxt), { domain: host, method: "dns-txt" }, input);
}

export function domainVerificationEvidence(record: DomainVerificationRecord, siteUrl?: string): EvidenceReference {
  return {
    type: "owner",
    note: `Domain ${record.domain} verified via ${record.method} (token hash ${record.tokenHash.slice(0, 16)}).`,
    observedAt: record.verifiedAt,
    ...(siteUrl ? { url: siteUrl } : {}),
  };
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const item = (value as Record<string, unknown>)[key];
      if (item !== undefined) sorted[key] = canonicalize(item);
    }
    return sorted;
  }
  return value;
}

/**
 * Hash of the stable operational definition. Mutable lifecycle fields (status, evidence)
 * are excluded so an approval survives verification bookkeeping.
 */
export function capabilityFingerprint(capability: CapabilityDefinition): string {
  const { status: _status, evidence: _evidence, ...stable } = capability;
  return createHash("sha256")
    .update(JSON.stringify(canonicalize(stable)), "utf8")
    .digest("hex");
}

/** Nobody can stand behind a text or a price for longer than this without looking at it again. */
export const MAX_APPROVAL_DAYS = 365;

export interface ApprovalRecordInput {
  siteUrl: string;
  owner: string;
  domainVerification: DomainVerificationRecord;
  now?: string;
  expiresAt?: string;
  requiresApproval?: boolean;
  note?: string;
}

export interface CreateOwnerApprovalInput extends ApprovalRecordInput {
  capability: CapabilityDefinition;
}

export function createOwnerApproval({ capability, ...input }: CreateOwnerApprovalInput): OwnerApproval {
  return createApprovalRecord({ id: capability.id, version: capability.version, fingerprint: capabilityFingerprint(capability) }, input);
}

/** Binds an owner of a verified domain to one exact version of a capability or an offer. */
export function createApprovalRecord(
  subject: { id: string; version: string; fingerprint: string },
  input: ApprovalRecordInput,
): OwnerApproval {
  const owner = input.owner.trim();
  if (!owner) throw new XvoisError("OWNER_APPROVAL_INVALID", "Approval owner is required.");
  const domain = parseSiteDomain(input.siteUrl);
  let verification: DomainVerificationRecord;
  try {
    verification = parseDomainVerificationRecord(input.domainVerification);
  } catch {
    throw new XvoisError("OWNER_APPROVAL_INVALID", "Invalid domain verification record.");
  }
  if (verification.domain !== domain) {
    throw new XvoisError("OWNER_APPROVAL_INVALID", `Domain verification record is for ${verification.domain}, not ${domain}.`);
  }
  const nowIso = input.now ?? new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  if (!Number.isFinite(nowMs)) throw new XvoisError("OWNER_APPROVAL_INVALID", "Approval timestamp is invalid.");
  let expiresAt: string | undefined;
  if (input.expiresAt !== undefined) {
    const expiresMs = Date.parse(input.expiresAt);
    if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
      throw new XvoisError("OWNER_APPROVAL_INVALID", "Approval expiry must be a valid future timestamp.");
    }
    if (expiresMs - nowMs > MAX_APPROVAL_DAYS * 86_400_000) {
      throw new XvoisError("OWNER_APPROVAL_INVALID", `An approval holds for ${MAX_APPROVAL_DAYS} days at most.`);
    }
    expiresAt = input.expiresAt;
  }
  return {
    capabilityId: subject.id,
    capabilityVersion: subject.version,
    capabilityFingerprint: subject.fingerprint,
    domain,
    owner,
    approvedAt: nowIso,
    ...(expiresAt ? { expiresAt } : {}),
    requiresApproval: input.requiresApproval === true,
    ...(input.note ? { note: input.note } : {}),
  };
}

export function verifyOwnerApproval(
  approval: OwnerApproval,
  input: { capability: CapabilityDefinition; siteUrl?: string; now?: string },
): OwnerApprovalCheck {
  const reasons: string[] = [];
  if (approval.capabilityId !== input.capability.id) reasons.push("Capability id does not match the approval.");
  if (approval.capabilityVersion !== input.capability.version) reasons.push("Capability version does not match the approval.");
  if (approval.capabilityFingerprint !== capabilityFingerprint(input.capability)) {
    reasons.push("Capability fingerprint does not match the approval.");
  }
  reasons.push(...checkApprovalScope(approval, input));
  return { valid: reasons.length === 0, reasons };
}

/** Checks who approved, for which domain, and when. The caller checks what was approved. */
export function checkApprovalScope(approval: OwnerApproval, input: { siteUrl?: string; now?: string }): string[] {
  const reasons: string[] = [];
  if (typeof approval.owner !== "string" || approval.owner.trim() === "") reasons.push("Approval owner is missing.");
  if (typeof approval.domain !== "string" || approval.domain.trim() === "") reasons.push("Approval domain is missing.");
  if (input.siteUrl) {
    try {
      const domain = parseSiteDomain(input.siteUrl);
      if (approval.domain !== domain) reasons.push(`Approval domain ${approval.domain} does not match site domain ${domain}.`);
    } catch {
      reasons.push("Site URL is invalid.");
    }
  }
  const nowMs = Date.parse(input.now ?? new Date().toISOString());
  const approvedMs = Date.parse(approval.approvedAt);
  if (!Number.isFinite(nowMs) || !Number.isFinite(approvedMs)) {
    reasons.push("Approval timestamps are invalid.");
  } else if (approvedMs > nowMs) {
    reasons.push("Approval timestamp is in the future.");
  }
  if (approval.expiresAt !== undefined) {
    const expiresMs = Date.parse(approval.expiresAt);
    if (!Number.isFinite(expiresMs)) reasons.push("Approval expiry is invalid.");
    else if (expiresMs <= nowMs) reasons.push("Approval has expired.");
  }
  return reasons;
}

/** Moves a capability to owner_confirmed (via draft) and records owner evidence. */
export function ownerConfirmCapability(
  capability: CapabilityDefinition,
  approval: OwnerApproval,
  options: { siteUrl: string; now?: string },
): CapabilityDefinition {
  const nowIso = options.now ?? new Date().toISOString();
  const check = verifyOwnerApproval(approval, { capability, siteUrl: options.siteUrl, now: nowIso });
  if (!check.valid) throw new XvoisError("OWNER_APPROVAL_INVALID", check.reasons.join(" "));

  let next = capability;
  if (next.status === "discovered" || next.status === "needs_review" || next.status === "disabled") {
    next = transitionStatus(next, "draft");
  }
  if (next.status === "draft") {
    next = transitionStatus(next, "owner_confirmed");
  } else if (next.status !== "owner_confirmed") {
    throw new XvoisError("OWNER_APPROVAL_INVALID", `Capability status "${capability.status}" cannot be owner confirmed.`);
  }
  if (approval.requiresApproval) {
    next = { ...next, permissions: next.permissions.map((permission) => ({ ...permission, requiresApproval: true })) };
  }
  const evidence: EvidenceReference = {
    type: "owner",
    note: `Owner ${approval.owner} approved ${capability.id} for ${approval.domain} (fingerprint ${approval.capabilityFingerprint.slice(0, 12)}).`,
    observedAt: nowIso,
    ...(options.siteUrl ? { url: options.siteUrl } : {}),
  };
  return { ...next, evidence: [...next.evidence, evidence] };
}
