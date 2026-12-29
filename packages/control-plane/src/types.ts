import type { CapabilityDefinition, JsonSchema, Offer } from "@xvois/compiler";
import type {
  ActionConsentPayload,
  ActionPolicy,
  DomainVerificationMethod,
  DomainVerificationRecord,
  OwnerApproval,
  ResolvedActionPolicy,
  TxtLookup,
} from "@xvois/trust";

export type MemberRole = "owner" | "agent";

export interface AuthContext {
  workspaceId: string;
  role: MemberRole;
  tokenId: string;
}

export interface WorkspaceBootstrap {
  workspaceId: string;
  name: string;
  ownerToken: string;
  agentToken: string;
  createdAt: string;
}

export interface DomainVerificationInput {
  siteUrl: string;
  /** Not needed. When it is given, it must be the token that this workspace got from `domainChallenge`. */
  token?: string;
  method?: DomainVerificationMethod;
}

export interface ActionHandlerRecord {
  id: string;
  workspaceId: string;
  capabilityId: string;
  method: string;
  url: string;
  createdAt: string;
  updatedAt: string;
  active: boolean;
  approval: OwnerApproval;
  headers?: Record<string, string>;
  authHeader?: string;
  authEnv?: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

export interface RegisterHandlerInput {
  capabilityId: string;
  url: string;
  owner: string;
  method?: string;
  headers?: Record<string, string>;
  authHeader?: string;
  authEnv?: string;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

export interface HandlerHttpRequest {
  handler: ActionHandlerRecord;
  handlerId: string;
  capabilityId: string;
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
  taskId: string;
  stepIndex: number;
  idempotencyKey: string;
  args: Record<string, unknown>;
}

export interface HandlerHttpResponse {
  status: number;
  contentType: string;
  headers: Record<string, string>;
  body: string;
}

export type HandlerTransport = (request: HandlerHttpRequest) => Promise<HandlerHttpResponse>;

export interface InvokeHttpHandlerInput {
  handler: ActionHandlerRecord;
  capabilityId: string;
  args: unknown;
  taskId: string;
  stepIndex: number;
  idempotencyKey: string;
  allowLoopback?: boolean;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

export interface ControlPlaneOptions {
  dataDir: string;
  now?: () => string;
  fetchText?: (url: string) => Promise<{ status: number; text: string }>;
  lookupTxt?: TxtLookup;
  /** Replaces the token of a workspace in tests. It must differ per workspace, or one can use the record of another. */
  domainToken?: (workspaceId: string, domain: string) => string;
  handlerTransport?: HandlerTransport;
  allowLoopback?: boolean;
  env?: Record<string, string | undefined>;
  /** Default handler timeout, used when the handler sets none. */
  handlerTimeoutMs?: number;
}

export interface StoredBundleRecord {
  id: string;
  workspaceId: string;
  name: string;
  version: string;
  contentHash: string;
  installedAt: string;
  files: Record<string, string>;
  capabilities: CapabilityDefinition[];
  heldBack: CapabilityDefinition[];
  offers?: Offer[];
}

export interface BundleSummary {
  id: string;
  name: string;
  version: string;
  contentHash: string;
  installedAt: string;
  published: number;
  heldBack: number;
}

export interface ActionDescriptor {
  capabilityId: string;
  bundleId: string;
  name: string;
  description: string;
  riskLevel: string;
  ownerApproved: boolean;
  inputSchema: JsonSchema;
  permissions: Array<{ scope: string; requiresApproval: boolean }>;
  policy: ResolvedActionPolicy;
  handler?: {
    id: string;
    method: string;
    url: string;
    active: boolean;
    updatedAt: string;
  };
}

export interface PolicyRecord {
  workspaceId: string;
  capabilityId: string;
  policy: ResolvedActionPolicy;
}

export interface DomainRecordEntry {
  workspaceId: string;
  record: DomainVerificationRecord;
}

/** `outcome_unknown`: the handler timed out, or the process stopped during the call. The action may have happened. */
export type TaskStatus = "running" | "awaiting_consent" | "completed" | "failed" | "canceled" | "outcome_unknown";

export type TaskStepStatus =
  "pending" | "awaiting_consent" | "running" | "succeeded" | "failed" | "denied" | "canceled" | "outcome_unknown";

export interface TaskError {
  code: string;
  message: string;
}

export interface TaskStep {
  index: number;
  capabilityId: string;
  args: unknown;
  status: TaskStepStatus;
  startedAt?: string;
  finishedAt?: string;
  receiptId?: string;
  error?: TaskError;
  /** Internal: names the lock of the handler call in progress. Not part of a returned task. */
  runId?: string;
}

export interface ActionReceipt {
  id: string;
  taskId: string;
  stepIndex: number;
  handlerId: string;
  capabilityId: string;
  httpStatus: number;
  contentType: string;
  bodyPreview: string;
  bodySha256: string;
  receivedAt: string;
  durationMs: number;
  consentId?: string;
  /** The Ed25519 consent token that was sent to the handler. Absent when the policy needs no consent. */
  consentToken?: string;
  /** Signed receipt claims: `verifyCompact(token, publicKey)` with `typ` "xvois-action-receipt". */
  token?: string;
}

/** What the owner's decision depends on, stored when consent is requested and compared at approval. */
export interface ConsentBinding {
  handlerHash: string;
  capabilityFingerprint: string;
  policyHash: string;
  policy: ResolvedActionPolicy;
}

/** Signed content of the `x-xvois-consent` header. */
export interface ActionConsentClaims extends ActionConsentPayload {
  typ: "xvois-action-consent";
  keyId: string;
  handlerHash: string;
  policyHash: string;
  method: string;
  url: string;
  idempotencyKey: string;
}

/** Signed content of `ActionReceipt.token`. */
export interface ActionReceiptClaims {
  typ: "xvois-action-receipt";
  keyId: string;
  receiptId: string;
  workspaceId: string;
  taskId: string;
  stepIndex: number;
  capabilityId: string;
  capabilityFingerprint: string;
  argsHash: string;
  handlerHash: string;
  idempotencyKey: string;
  httpStatus: number;
  bodySha256: string;
  receivedAt: string;
  consentId?: string;
  consentTokenSha256?: string;
}

export interface SigningKeyInfo {
  keyId: string;
  alg: "ed25519";
  publicKey: string;
  use: Array<"consent" | "receipt">;
  status: "active";
}

export type ConsentStatus = "pending" | "approved" | "denied" | "expired" | "canceled";

export interface ConsentSummary {
  capabilityId: string;
  capabilityName: string;
  riskLevel: string;
  arguments: unknown;
  handler?: { id: string; method: string; url: string };
  /** Role of the token that started the task. */
  requestedBy?: string;
  /** What the caller said about itself. Never verified. */
  onBehalfOf?: string;
}

export interface ConsentRecord {
  id: string;
  workspaceId: string;
  taskId: string;
  stepIndex: number;
  capabilityId: string;
  capabilityName: string;
  args: unknown;
  argsHash: string;
  status: ConsentStatus;
  createdAt: string;
  expiresAt: string;
  decidedAt?: string;
  /** Role of the token that decided. */
  decidedBy?: string;
  decidedByTokenId?: string;
  /** What the decider said about itself. Never verified. */
  onBehalfOf?: string;
  cancelReason?: string;
  binding?: ConsentBinding;
  token?: string;
  summary: ConsentSummary;
}

export interface StoredTask {
  id: string;
  workspaceId: string;
  status: TaskStatus;
  steps: TaskStep[];
  receipts: ActionReceipt[];
  pendingConsentId?: string;
  createdAt: string;
  updatedAt: string;
  /** Role of the token that started the task. */
  requestedBy?: string;
  requestedByTokenId?: string;
  /** What the caller said about itself. Never verified. */
  onBehalfOf?: string;
  idempotencyKey?: string;
  error?: TaskError;
  completedAt?: string;
}

export interface Task extends Omit<StoredTask, "pendingConsentId"> {
  pendingConsent?: ConsentRecord;
}

export interface TaskStepInput {
  capabilityId: string;
  args?: unknown;
}

export interface StartTaskInput {
  steps: TaskStepInput[];
  /** Free text about who the caller acts for. Stored as an unverified claim, never as the actor. */
  onBehalfOf?: string;
  /** Older name of `onBehalfOf`. */
  requestedBy?: string;
  idempotencyKey?: string;
}

export interface ConsentDecisionInput {
  /** What the decider says about itself. Stored as an unverified claim. */
  onBehalfOf?: string;
  /** Older name of `onBehalfOf`. */
  actor?: string;
}

export interface AuditEntry {
  id: string;
  at: string;
  workspaceId: string;
  action: string;
  /** Role of the authenticated token, or "system". Never taken from input. */
  actor: string;
  actorTokenId?: string;
  /** What the caller said about itself. Never verified. */
  onBehalfOf?: string;
  taskId?: string;
  stepIndex?: number;
  capabilityId?: string;
  detail?: string;
}

export type { ActionConsentPayload, ActionPolicy, CapabilityDefinition, JsonSchema, Offer, OwnerApproval };
