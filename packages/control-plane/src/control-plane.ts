import { createHash, randomBytes, randomUUID } from "node:crypto";
import { isDirectlyPriced, type CapabilityDefinition, type Offer } from "@xvois/compiler";
import { loadBundleFromFiles } from "@xvois/runtime";
import { XvoisError, redactText } from "@xvois/shared";
import {
  createHmacQuoteSigner,
  createOwnerApproval,
  createDomainChallenge,
  createGuardedFetchText,
  evaluateActionPolicy,
  hashActionArguments,
  issueQuote,
  parseSiteDomain,
  parseVerifiableSite,
  prepareQuote,
  resolveActionPolicy,
  signQuote,
  validateArguments,
  validateQuote,
  verifyDnsTxtDomain,
  verifyOwnerApproval,
  verifyWellKnownDomain,
  type ActionPolicy,
  type DomainChallenge,
  type DomainVerificationRecord,
  type IssueQuoteInput,
  type OwnerApproval,
  type Quote,
  type ResolvedActionPolicy,
} from "@xvois/trust";
import { bindConsent, bindingChanges } from "./consent-binding.js";
import { buildHandlerRequest, sendHttpRequest } from "./handler-client.js";
import { backUpLegacyState, interruptedLegacyStep, moveCallerClaims, readLegacyState } from "./legacy-state.js";
import { RunLocks } from "./run-locks.js";
import { MASTER_KEY_ENV, SigningKeys } from "./signing-keys.js";
import { StateDatabase, type StateRows } from "./state-db.js";
import type {
  ActionConsentClaims,
  ActionDescriptor,
  ActionHandlerRecord,
  ActionReceipt,
  ActionReceiptClaims,
  AuditEntry,
  AuthContext,
  BundleSummary,
  ConsentRecord,
  ConsentStatus,
  ControlPlaneOptions,
  DomainRecordEntry,
  DomainVerificationInput,
  HandlerHttpRequest,
  HandlerHttpResponse,
  HandlerTransport,
  MemberRole,
  PolicyRecord,
  RegisterHandlerInput,
  SigningKeyInfo,
  StartTaskInput,
  StoredBundleRecord,
  StoredTask,
  Task,
  TaskError,
  TaskStep,
  WorkspaceBootstrap,
} from "./types.js";

/** Carries the signed consent token to the handler. */
export const CONSENT_HEADER = "x-xvois-consent";
const DEFAULT_HANDLER_TIMEOUT_MS = 10_000;
/** Added to the longest possible handler call, for clock differences and slow connections. */
const EXECUTION_GRACE_MS = 60_000;
const PROCESS_STOPPED = "The control plane stopped while this step was running";
const MAX_AUDIT_ENTRIES = 5000;
const HANDLER_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
const CONSENT_STATUSES = new Set<ConsentStatus>(["pending", "approved", "denied", "expired", "canceled"]);

interface StoredWorkspace {
  id: string;
  name: string;
  createdAt: string;
  /** Public half of the consent key, kept to notice when the key file was replaced. */
  consentKey?: { keyId: string; publicKey: string };
}

interface TokenRecord {
  id: string;
  workspaceId: string;
  role: MemberRole;
  tokenHash: string;
  createdAt: string;
}

interface StoredState {
  workspaces: Record<string, StoredWorkspace>;
  tokens: TokenRecord[];
  domains: DomainRecordEntry[];
  bundles: StoredBundleRecord[];
  handlers: ActionHandlerRecord[];
  policies: PolicyRecord[];
  tasks: StoredTask[];
  consents: ConsentRecord[];
  quotes: StoredQuoteRecord[];
  audit: AuditEntry[];
}

interface StoredQuoteRecord {
  workspaceId: string;
  quote: Quote;
}

interface StepContext {
  capability: CapabilityDefinition;
  handler: ActionHandlerRecord;
  policy: ResolvedActionPolicy;
}

/** Who caused a change: always an authenticated token or the system itself. */
interface Actor {
  role: MemberRole | "system";
  tokenId?: string;
  onBehalfOf?: string;
}

/** A step that is stored as running. The handler may be called exactly for this. */
interface StepRun {
  id: string;
  taskId: string;
  stepIndex: number;
  request: HandlerHttpRequest;
  maxAttempts: number;
  capabilityFingerprint: string;
  handlerHash: string;
  argsHash: string;
  consentId?: string;
  consentToken?: string;
}

/** `timedOut`: at least one attempt got no answer in time, so the action may have happened. */
type HandlerOutcome = { response: HandlerHttpResponse; durationMs: number } | { error: TaskError; timedOut: boolean };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function hashFiles(files: Record<string, string>): string {
  const hash = createHash("sha256");
  for (const key of Object.keys(files).sort()) {
    hash.update(key, "utf8");
    hash.update("\0", "utf8");
    hash.update(files[key] ?? "", "utf8");
    hash.update("\0", "utf8");
  }
  return hash.digest("hex");
}

function auditActor(actor: Actor): Pick<AuditEntry, "actor" | "actorTokenId" | "onBehalfOf"> {
  return {
    actor: actor.role,
    ...(actor.tokenId ? { actorTokenId: actor.tokenId } : {}),
    ...(actor.onBehalfOf ? { onBehalfOf: actor.onBehalfOf } : {}),
  };
}

function emptyState(): StoredState {
  return {
    workspaces: {},
    tokens: [],
    domains: [],
    bundles: [],
    handlers: [],
    policies: [],
    tasks: [],
    consents: [],
    quotes: [],
    audit: [],
  };
}

const COLLECTIONS: ReadonlyArray<{
  name: Exclude<keyof StoredState, "workspaces">;
  key: (item: never) => string;
}> = [
  { name: "tokens", key: (item: TokenRecord) => item.id },
  { name: "domains", key: (item: DomainRecordEntry) => `${item.workspaceId} ${item.record.domain}` },
  { name: "bundles", key: (item: StoredBundleRecord) => `${item.workspaceId} ${item.contentHash}` },
  { name: "handlers", key: (item: ActionHandlerRecord) => `${item.workspaceId} ${item.capabilityId}` },
  { name: "policies", key: (item: PolicyRecord) => `${item.workspaceId} ${item.capabilityId}` },
  { name: "tasks", key: (item: StoredTask) => item.id },
  { name: "consents", key: (item: ConsentRecord) => item.id },
  { name: "quotes", key: (item: StoredQuoteRecord) => item.quote.quoteId },
  { name: "audit", key: (item: AuditEntry) => item.id },
];

/** Rows are stored oldest first. Bundles are the one list that memory keeps newest first. */
function toRows(state: StoredState): StateRows {
  const rows: StateRows = {
    workspaces: Object.values(state.workspaces).map((item) => ({ key: item.id, data: JSON.stringify(item) })),
  };
  for (const { name, key } of COLLECTIONS) {
    const items = state[name].map((item) => ({ key: key(item as never), data: JSON.stringify(item) }));
    rows[name] = name === "bundles" ? items.reverse() : items;
  }
  return rows;
}

function fromRows(rows: StateRows): StoredState {
  const state = emptyState();
  for (const row of rows.workspaces ?? []) state.workspaces[row.key] = JSON.parse(row.data) as StoredWorkspace;
  for (const { name } of COLLECTIONS) {
    const items = (rows[name] ?? []).map((row) => JSON.parse(row.data) as never);
    state[name] = name === "bundles" ? items.reverse() : items;
  }
  return state;
}

function readSiteUrl(bundle: StoredBundleRecord): string | undefined {
  try {
    const manifest = JSON.parse(bundle.files["agent-manifest.json"] ?? "") as { xvois?: { site?: { url?: unknown } } };
    const url = manifest.xvois?.site?.url;
    return typeof url === "string" && parseSiteDomain(url) ? url : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Local single-process control plane for owner-registered action handlers and
 * durable action workflows. State lives in a SQLite file under `dataDir`:
 * workspaces with hashed bearer tokens, domain verifications, installed bundle
 * snapshots, handler approvals, policies, tasks, consents, receipts, and audit.
 * Signing keys live in a separate file or in an environment variable.
 *
 * Write actions never run without an owner-registered handler and an explicit
 * owner consent decision unless the owner explicitly disabled approval for a
 * low-risk capability. Every step uses an idempotency key (`taskId:stepIndex`).
 *
 * Every change goes through `transact`, which holds the write lock, starts from
 * the newest state and saves at the end. `transact` replaces the state objects,
 * so look tasks and steps up again after an `await`.
 */
export class ControlPlane {
  readonly options: ControlPlaneOptions;
  private state: StoredState = emptyState();
  private readonly db: StateDatabase;
  private readonly keys: SigningKeys;
  private readonly runs: RunLocks;
  private readonly transport: HandlerTransport;
  private readonly clock: () => string;

  constructor(options: ControlPlaneOptions) {
    if (!options || typeof options.dataDir !== "string" || options.dataDir.trim() === "") {
      throw new XvoisError("CONFIG_ERROR", "ControlPlane requires a dataDir.");
    }
    this.options = options;
    this.clock = options.now ?? (() => new Date().toISOString());
    this.transport =
      options.handlerTransport ??
      ((request: HandlerHttpRequest): Promise<HandlerHttpResponse> =>
        sendHttpRequest(request, {
          allowLoopback: options.allowLoopback ?? false,
          timeoutMs: request.handler.timeoutMs ?? options.handlerTimeoutMs,
          maxResponseBytes: request.handler.maxResponseBytes,
        }));
    this.db = new StateDatabase(options.dataDir);
    this.runs = new RunLocks(options.dataDir);
    this.keys = new SigningKeys(options.dataDir, options.env ?? process.env);
    this.start();
  }

  /** Imports an old JSON state once, checks the signing keys, and settles steps that a stopped process left behind. */
  private start(): void {
    const legacy = readLegacyState(this.options.dataDir);
    this.transact(() => {
      const imported = this.db.getMeta("legacy_import");
      if (legacy && imported === undefined) {
        if (Object.keys(this.state.workspaces).length > 0) {
          throw new XvoisError(
            "CONFIG_ERROR",
            "Both control-plane.json and control-plane.db hold data. Move the one you do not need away.",
          );
        }
        this.importLegacyState(legacy.data);
        this.db.setMeta("legacy_import", legacy.sha256);
      } else if (legacy && imported !== legacy.sha256) {
        throw new XvoisError(
          "CONFIG_ERROR",
          "control-plane.json changed after it was imported. Move it away to continue with control-plane.db.",
        );
      }
      this.checkSigningKeys();
      this.settleLostRuns();
    });
    if (legacy) backUpLegacyState(this.options.dataDir);
  }

  private importLegacyState(data: Record<string, unknown>): void {
    const state = emptyState();
    for (const [id, raw] of Object.entries(isRecord(data.workspaces) ? data.workspaces : {})) {
      const workspace = raw as StoredWorkspace;
      // The old secret sat in a readable file, so it is not reused: new keys are created for every workspace.
      state.workspaces[id] = { id, name: workspace.name, createdAt: workspace.createdAt };
    }
    for (const { name } of COLLECTIONS) {
      if (Array.isArray(data[name])) state[name] = data[name] as never;
    }
    this.state = state;
    this.keys.create(Object.keys(state.workspaces));
    moveCallerClaims(state.tasks, state.consents);
    for (const task of state.tasks) {
      const step = interruptedLegacyStep(task);
      if (step) this.markOutcomeUnknown(task, step, PROCESS_STOPPED, { role: "system" });
    }
    for (const workspaceId of Object.keys(state.workspaces)) {
      this.addAudit({
        workspaceId,
        action: "state.imported",
        actor: "system",
        detail: "Imported control-plane.json. New signing keys were created; quotes signed before this no longer verify.",
      });
    }
  }

  private checkSigningKeys(): void {
    for (const workspace of Object.values(this.state.workspaces)) {
      const { keyId, publicKey } = this.keys.get(workspace.id).signer;
      if (workspace.consentKey?.publicKey === publicKey) continue;
      if (workspace.consentKey) {
        this.addAudit({
          workspaceId: workspace.id,
          action: "signing_key.changed",
          actor: "system",
          detail: `Consent key ${workspace.consentKey.keyId} was replaced by ${keyId}. Handlers need the new public key.`,
        });
      }
      workspace.consentKey = { keyId, publicKey };
    }
  }

  /** Takes over changes that another process saved. */
  private refresh(): void {
    const rows = this.db.readIfChanged();
    if (rows) this.state = fromRows(rows);
  }

  /** Runs `work` on the newest state under the write lock and saves the result. Nothing is saved when it throws. */
  private transact<T>(work: () => T): T {
    if (this.db.inTransaction) return work();
    return this.runs.undoOnError(() =>
      this.db.transaction(() => {
        this.refresh();
        const result = work();
        this.db.write(toRows(this.state));
        return result;
      }),
    );
  }

  /**
   * Saves changes made outside `transact`. Rows that another process changed as well are refused with
   * STORE_CONFLICT; its other rows are kept.
   */
  private save(): void {
    if (this.db.inTransaction) return;
    this.db.transaction(() => this.db.write(toRows(this.state)));
  }

  // ---------------------------------------------------------------- workspaces and auth

  bootstrapWorkspace(name: string): WorkspaceBootstrap {
    const workspaceName = typeof name === "string" ? name.trim() : "";
    if (!workspaceName || workspaceName.length > 120) {
      throw new XvoisError("INVALID_ARGUMENTS", "Workspace name must be 1-120 characters.");
    }
    const now = this.clock();
    const workspaceId = `ws_${randomUUID()}`;
    const ownerToken = `xvois_owner_${randomBytes(24).toString("hex")}`;
    const agentToken = `xvois_agent_${randomBytes(24).toString("hex")}`;
    this.transact(() => {
      this.keys.create([workspaceId]);
      const { keyId, publicKey } = this.keys.get(workspaceId).signer;
      this.state.workspaces[workspaceId] = { id: workspaceId, name: workspaceName, createdAt: now, consentKey: { keyId, publicKey } };
      this.state.tokens.push(
        { id: `tok_${randomUUID()}`, workspaceId, role: "owner", tokenHash: hashToken(ownerToken), createdAt: now },
        { id: `tok_${randomUUID()}`, workspaceId, role: "agent", tokenHash: hashToken(agentToken), createdAt: now },
      );
    });
    return { workspaceId, name: workspaceName, ownerToken, agentToken, createdAt: now };
  }

  countWorkspaces(): number {
    this.refresh();
    return Object.keys(this.state.workspaces).length;
  }

  authenticate(token: string): AuthContext | undefined {
    if (typeof token !== "string" || token.length < 16 || token.length > 512) return undefined;
    this.refresh();
    const hash = hashToken(token);
    const record = this.state.tokens.find((item) => item.tokenHash === hash);
    if (!record) return undefined;
    if (!this.state.workspaces[record.workspaceId]) return undefined;
    return { workspaceId: record.workspaceId, role: record.role, tokenId: record.id };
  }

  private requireOwner(auth: AuthContext): void {
    this.refresh();
    if (!auth || auth.role !== "owner") {
      throw new XvoisError("FORBIDDEN", "Only the workspace owner can perform this action.");
    }
    if (!this.state.workspaces[auth.workspaceId]) {
      throw new XvoisError("FORBIDDEN", "Workspace is not recognized.");
    }
  }

  /** `signingSecret` comes from the key store. It is never part of the saved state. */
  private requireWorkspace(auth: AuthContext): StoredWorkspace & { signingSecret: string } {
    this.refresh();
    const workspace = auth ? this.state.workspaces[auth.workspaceId] : undefined;
    if (!workspace) throw new XvoisError("FORBIDDEN", "Workspace is not recognized.");
    return { ...workspace, signingSecret: this.keys.get(workspace.id).signingSecret };
  }

  /** The key that handlers and third parties need to check consent tokens and receipts. */
  listSigningKeys(auth: AuthContext): SigningKeyInfo[] {
    const { signer } = this.keys.get(this.requireWorkspace(auth).id);
    return [{ keyId: signer.keyId, alg: signer.alg, publicKey: signer.publicKey, use: ["consent", "receipt"], status: "active" }];
  }

  private addAudit(entry: Omit<AuditEntry, "id" | "at"> & { workspaceId: string }): void {
    this.state.audit.push({ id: `audit_${randomUUID()}`, at: this.clock(), ...entry });
    if (this.state.audit.length > MAX_AUDIT_ENTRIES) {
      this.state.audit.splice(0, this.state.audit.length - MAX_AUDIT_ENTRIES);
    }
  }

  // ---------------------------------------------------------------- bundles

  installBundle(auth: AuthContext, files: unknown): BundleSummary {
    return this.transact(() => this.applyInstallBundle(auth, files));
  }

  private applyInstallBundle(auth: AuthContext, files: unknown): BundleSummary {
    this.requireOwner(auth);
    if (!isRecord(files) || Object.keys(files).length === 0) {
      throw new XvoisError("VALIDATION_FAILED", "Bundle files are missing or invalid.");
    }
    const normalized: Record<string, string> = {};
    for (const [key, value] of Object.entries(files)) {
      if (typeof value !== "string") throw new XvoisError("VALIDATION_FAILED", `Bundle file ${key} must contain text.`);
      if (key.startsWith("/") || key.includes("..") || key.includes("\\")) {
        throw new XvoisError("VALIDATION_FAILED", `Bundle file path is invalid: ${key}`);
      }
      normalized[key] = value;
    }
    const loaded = loadBundleFromFiles(normalized);
    if (loaded.issues.length > 0) {
      throw new XvoisError("VALIDATION_FAILED", `Bundle has invalid capabilities: ${loaded.issues.join(" ")}`);
    }
    const now = this.clock();
    const contentHash = hashFiles(normalized);
    const version = loaded.manifest.xvois?.bundleVersion ?? "0.0.0";
    const existing = this.state.bundles.find((item) => item.workspaceId === auth.workspaceId && item.contentHash === contentHash);
    const record: StoredBundleRecord = {
      id: existing?.id ?? `bundle_${contentHash.slice(0, 16)}`,
      workspaceId: auth.workspaceId,
      name: loaded.manifest.name,
      version,
      contentHash,
      installedAt: now,
      files: normalized,
      capabilities: loaded.capabilities,
      heldBack: loaded.heldBack,
      offers: loaded.offers,
    };
    this.state.bundles = [
      record,
      ...this.state.bundles.filter((item) => !(item.workspaceId === auth.workspaceId && item.contentHash === contentHash)),
    ];
    this.addAudit({
      workspaceId: auth.workspaceId,
      action: "bundle.installed",
      ...auditActor(auth),
      detail: `Installed ${record.name}@${record.version} (${record.capabilities.length} published, ${record.heldBack.length} held back).`,
    });
    this.save();
    return this.bundleSummary(record);
  }

  private bundleSummary(record: StoredBundleRecord): BundleSummary {
    return {
      id: record.id,
      name: record.name,
      version: record.version,
      contentHash: record.contentHash,
      installedAt: record.installedAt,
      published: record.capabilities.length,
      heldBack: record.heldBack.length,
    };
  }

  listBundles(auth: AuthContext): BundleSummary[] {
    this.requireWorkspace(auth);
    return this.state.bundles.filter((item) => item.workspaceId === auth.workspaceId).map((item) => this.bundleSummary(item));
  }

  private findCapability(workspaceId: string, capabilityId: string): { capability: CapabilityDefinition; bundleId: string } | undefined {
    for (const bundle of this.currentBundles(workspaceId)) {
      const capability =
        bundle.capabilities.find((item) => item.id === capabilityId) ?? bundle.heldBack.find((item) => item.id === capabilityId);
      if (capability) return { capability, bundleId: bundle.id };
    }
    return undefined;
  }

  // ---------------------------------------------------------------- domains

  /** What the owner must publish. The token belongs to this workspace and is never taken from a request. */
  domainChallenge(auth: AuthContext, siteUrl: string): DomainChallenge {
    this.requireOwner(auth);
    if (typeof siteUrl !== "string") throw new XvoisError("INVALID_ARGUMENTS", "domainChallenge requires siteUrl.");
    const allowLoopback = this.options.allowLoopback ?? false;
    const { domain } = parseVerifiableSite(siteUrl, { allowLoopback });
    const token = this.options.domainToken?.(auth.workspaceId, domain) ?? this.keys.domainToken(auth.workspaceId, domain);
    return createDomainChallenge(siteUrl, { token });
  }

  async verifyDomain(auth: AuthContext, input: DomainVerificationInput): Promise<DomainVerificationRecord> {
    this.requireOwner(auth);
    if (!isRecord(input) || typeof input.siteUrl !== "string") {
      throw new XvoisError("INVALID_ARGUMENTS", "verifyDomain requires siteUrl.");
    }
    const method = input.method ?? "well-known";
    if (method !== "well-known" && method !== "dns-txt") {
      throw new XvoisError("INVALID_ARGUMENTS", "Domain verification method must be well-known or dns-txt.");
    }
    const { token } = this.domainChallenge(auth, input.siteUrl);
    if (input.token !== undefined && input.token !== token) {
      throw new XvoisError("DOMAIN_VERIFICATION_FAILED", "This is not the token of this workspace. Get it from the domain challenge.");
    }
    const now = this.clock();
    let record: DomainVerificationRecord;
    if (method === "dns-txt") {
      if (!this.options.lookupTxt) {
        throw new XvoisError("CONFIG_ERROR", "DNS TXT verification is not configured on this control plane.");
      }
      record = await verifyDnsTxtDomain({
        siteUrl: input.siteUrl,
        token,
        now,
        lookupTxt: this.options.lookupTxt,
      });
    } else {
      const allowLoopback = this.options.allowLoopback ?? false;
      const fetchText = this.options.fetchText ?? createGuardedFetchText({ allowLoopback });
      record = await verifyWellKnownDomain({ siteUrl: input.siteUrl, token, now, allowLoopback, fetchText });
    }
    this.transact(() => {
      this.state.domains = [
        ...this.state.domains.filter((item) => !(item.workspaceId === auth.workspaceId && item.record.domain === record.domain)),
        { workspaceId: auth.workspaceId, record: { ...record } },
      ];
      this.addAudit({
        workspaceId: auth.workspaceId,
        action: "domain.verified",
        ...auditActor(auth),
        detail: `Verified ${record.domain} via ${record.method}.`,
      });
    });
    return { ...record };
  }

  listDomains(auth: AuthContext): DomainVerificationRecord[] {
    this.requireWorkspace(auth);
    return this.state.domains.filter((item) => item.workspaceId === auth.workspaceId).map((item) => ({ ...item.record }));
  }

  // ---------------------------------------------------------------- policies

  private findPolicy(workspaceId: string, capabilityId: string): ResolvedActionPolicy | undefined {
    return this.state.policies.find((item) => item.workspaceId === workspaceId && item.capabilityId === capabilityId)?.policy;
  }

  private validatePolicyInput(input: unknown): ActionPolicy {
    if (input === undefined || input === null) return {};
    if (!isRecord(input)) throw new XvoisError("INVALID_ARGUMENTS", "Policy must be a JSON object.");
    const policy: ActionPolicy = {};
    if (input.requiresApproval !== undefined) {
      if (typeof input.requiresApproval !== "boolean") {
        throw new XvoisError("INVALID_ARGUMENTS", "Policy requiresApproval must be a boolean.");
      }
      policy.requiresApproval = input.requiresApproval;
    }
    for (const field of ["consentTtlSeconds", "maxAttempts"] as const) {
      if (input[field] !== undefined) {
        if (typeof input[field] !== "number" || !Number.isFinite(input[field])) {
          throw new XvoisError("INVALID_ARGUMENTS", `Policy ${field} must be a number.`);
        }
        policy[field] = input[field];
      }
    }
    if (input.inputLimits !== undefined) {
      if (!isRecord(input.inputLimits)) {
        throw new XvoisError("INVALID_ARGUMENTS", "Policy inputLimits must be an object.");
      }
      const limits: Record<string, { minimum?: number; maximum?: number; maxLength?: number }> = {};
      for (const [key, raw] of Object.entries(input.inputLimits)) {
        if (!isRecord(raw)) throw new XvoisError("INVALID_ARGUMENTS", `Policy limit for ${key} must be an object.`);
        const limit: { minimum?: number; maximum?: number; maxLength?: number } = {};
        for (const field of ["minimum", "maximum", "maxLength"] as const) {
          if (raw[field] !== undefined) {
            if (typeof raw[field] !== "number" || !Number.isFinite(raw[field])) {
              throw new XvoisError("INVALID_ARGUMENTS", `Policy limit ${key}.${field} must be a number.`);
            }
            limit[field] = raw[field];
          }
        }
        limits[key] = limit;
      }
      policy.inputLimits = limits;
    }
    return policy;
  }

  setPolicy(auth: AuthContext, capabilityId: string, rawPolicy: unknown): ResolvedActionPolicy {
    return this.transact(() => this.applyPolicy(auth, capabilityId, rawPolicy));
  }

  private applyPolicy(auth: AuthContext, capabilityId: string, rawPolicy: unknown): ResolvedActionPolicy {
    this.requireOwner(auth);
    if (typeof capabilityId !== "string" || capabilityId.trim() === "") {
      throw new XvoisError("INVALID_ARGUMENTS", "capabilityId is required.");
    }
    const found = this.findCapability(auth.workspaceId, capabilityId);
    if (!found) throw new XvoisError("CAPABILITY_NOT_FOUND", `Capability "${capabilityId}" is not installed in this workspace.`);
    if (found.capability.invocation.kind !== "site_action") {
      throw new XvoisError("UNSUPPORTED_CAPABILITY", `Capability "${capabilityId}" is not a site_action capability.`);
    }
    const incoming = this.validatePolicyInput(rawPolicy);
    const existing = this.findPolicy(auth.workspaceId, capabilityId);
    const resolved = resolveActionPolicy({ ...(existing ?? {}), ...incoming });
    this.state.policies = [
      ...this.state.policies.filter((item) => !(item.workspaceId === auth.workspaceId && item.capabilityId === capabilityId)),
      { workspaceId: auth.workspaceId, capabilityId, policy: resolved },
    ];
    this.addAudit({
      workspaceId: auth.workspaceId,
      action: "policy.updated",
      ...auditActor(auth),
      capabilityId,
      detail: `requiresApproval=${resolved.requiresApproval}, consentTtlSeconds=${resolved.consentTtlSeconds}, maxAttempts=${resolved.maxAttempts}.`,
    });
    this.save();
    return clone(resolved);
  }

  // ---------------------------------------------------------------- handlers

  registerHandler(auth: AuthContext, input: RegisterHandlerInput): ActionHandlerRecord {
    return this.transact(() => this.applyHandler(auth, input));
  }

  private applyHandler(auth: AuthContext, input: RegisterHandlerInput): ActionHandlerRecord {
    this.requireOwner(auth);
    if (!isRecord(input)) throw new XvoisError("INVALID_ARGUMENTS", "Handler registration requires a JSON object.");
    const capabilityId = input.capabilityId;
    const url = input.url;
    const owner = input.owner;
    if (typeof capabilityId !== "string" || capabilityId.trim() === "") {
      throw new XvoisError("INVALID_ARGUMENTS", "capabilityId is required.");
    }
    if (typeof url !== "string" || url.trim() === "") throw new XvoisError("INVALID_ARGUMENTS", "Handler url is required.");
    if (typeof owner !== "string" || owner.trim() === "") throw new XvoisError("INVALID_ARGUMENTS", "Handler owner is required.");
    const found = this.findCapability(auth.workspaceId, capabilityId);
    if (!found) throw new XvoisError("CAPABILITY_NOT_FOUND", `Capability "${capabilityId}" is not installed in this workspace.`);
    const capability = found.capability;
    if (capability.invocation.kind !== "site_action" && capability.invocation.kind !== "quote") {
      throw new XvoisError("UNSUPPORTED_CAPABILITY", `Capability "${capabilityId}" is not a site_action or quote capability.`);
    }
    if (capability.riskLevel === "high") {
      throw new XvoisError("ACTION_FAILED", `High-risk capability "${capabilityId}" cannot be registered as a remote handler.`);
    }
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new XvoisError("INVALID_URL", `Not a valid handler URL: ${url}`);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new XvoisError("INVALID_URL", `Handler URL must use http or https: ${parsed.protocol}`);
    }
    if (parsed.username || parsed.password) {
      throw new XvoisError("BLOCKED_URL", "Handler URLs with embedded credentials are not allowed.");
    }
    const method = (typeof input.method === "string" && input.method.trim() ? input.method : "POST").toUpperCase();
    if (!HANDLER_METHODS.has(method)) {
      throw new XvoisError("INVALID_ARGUMENTS", `Handler method "${method}" is not supported.`);
    }
    const domain = parseSiteDomain(url);
    const domainEntry = this.state.domains.find((item) => item.workspaceId === auth.workspaceId && item.record.domain === domain);
    if (!domainEntry) {
      throw new XvoisError("DOMAIN_VERIFICATION_FAILED", `Domain ${domain} is not verified for this workspace.`);
    }
    let headers: Record<string, string> | undefined;
    if (input.headers !== undefined) {
      if (!isRecord(input.headers)) throw new XvoisError("INVALID_ARGUMENTS", "Handler headers must be an object.");
      headers = {};
      for (const [key, value] of Object.entries(input.headers)) {
        if (/^x-xvois-/i.test(key)) throw new XvoisError("INVALID_ARGUMENTS", `Handler header "${key}" is reserved.`);
        if (!/^[A-Za-z0-9-]{1,64}$/.test(key) || typeof value !== "string" || /[\r\n]/.test(value) || value.length > 1024) {
          throw new XvoisError("INVALID_ARGUMENTS", `Handler header "${key}" is invalid.`);
        }
        headers[key] = value;
      }
    }
    if (input.authHeader !== undefined && (typeof input.authHeader !== "string" || !/^[A-Za-z0-9-]{1,64}$/.test(input.authHeader))) {
      throw new XvoisError("INVALID_ARGUMENTS", "Handler authHeader must be a valid header name.");
    }
    if (input.authHeader !== undefined && /^x-xvois-/i.test(input.authHeader)) {
      throw new XvoisError("INVALID_ARGUMENTS", `Handler header "${input.authHeader}" is reserved.`);
    }
    if (input.authEnv !== undefined && (typeof input.authEnv !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(input.authEnv))) {
      throw new XvoisError("INVALID_ARGUMENTS", "Handler authEnv must be a valid environment variable name.");
    }
    // Compared without case, because environment names on Windows ignore it.
    if (input.authEnv?.toUpperCase() === MASTER_KEY_ENV) {
      throw new XvoisError("INVALID_ARGUMENTS", "Handler authEnv must not name the control plane's own master key.");
    }
    const timeoutMs = input.timeoutMs === undefined ? undefined : input.timeoutMs;
    if (
      timeoutMs !== undefined &&
      (typeof timeoutMs !== "number" || !Number.isFinite(timeoutMs) || timeoutMs < 100 || timeoutMs > 60_000)
    ) {
      throw new XvoisError("INVALID_ARGUMENTS", "Handler timeoutMs must be between 100 and 60000.");
    }
    const maxResponseBytes = input.maxResponseBytes === undefined ? undefined : input.maxResponseBytes;
    if (
      maxResponseBytes !== undefined &&
      (typeof maxResponseBytes !== "number" || !Number.isFinite(maxResponseBytes) || maxResponseBytes < 256 || maxResponseBytes > 5_000_000)
    ) {
      throw new XvoisError("INVALID_ARGUMENTS", "Handler maxResponseBytes must be between 256 and 5000000.");
    }
    const now = this.clock();
    const verification: DomainVerificationRecord = { ...domainEntry.record };
    const approval = createOwnerApproval({
      capability,
      siteUrl: url,
      owner: owner.trim(),
      domainVerification: verification,
      now,
      requiresApproval: true,
    });
    const existing = this.state.handlers.find((item) => item.workspaceId === auth.workspaceId && item.capabilityId === capabilityId);
    const handler: ActionHandlerRecord = {
      id: existing?.id ?? `handler_${randomUUID()}`,
      workspaceId: auth.workspaceId,
      capabilityId,
      method,
      url: parsed.toString(),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      active: true,
      approval,
      ...(headers ? { headers } : {}),
      ...(input.authHeader !== undefined ? { authHeader: input.authHeader } : {}),
      ...(input.authEnv !== undefined ? { authEnv: input.authEnv } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(maxResponseBytes !== undefined ? { maxResponseBytes } : {}),
    };
    this.state.handlers = [
      ...this.state.handlers.filter((item) => !(item.workspaceId === auth.workspaceId && item.capabilityId === capabilityId)),
      handler,
    ];
    this.addAudit({
      workspaceId: auth.workspaceId,
      action: existing ? "handler.updated" : "handler.registered",
      ...auditActor(auth),
      capabilityId,
      detail: `${method} ${handler.url} (domain ${domain}, owner ${approval.owner}).`,
    });
    this.save();
    return clone(handler);
  }

  listHandlers(auth: AuthContext): ActionHandlerRecord[] {
    this.requireWorkspace(auth);
    return this.state.handlers.filter((item) => item.workspaceId === auth.workspaceId).map((item) => clone(item));
  }

  listActions(auth: AuthContext): ActionDescriptor[] {
    this.requireWorkspace(auth);
    const seen = new Set<string>();
    const actions: ActionDescriptor[] = [];
    for (const bundle of this.state.bundles) {
      if (bundle.workspaceId !== auth.workspaceId) continue;
      for (const capability of [...bundle.capabilities, ...bundle.heldBack]) {
        if (capability.invocation.kind !== "site_action") continue;
        if (seen.has(capability.id)) continue;
        seen.add(capability.id);
        const handler = this.state.handlers.find(
          (item) => item.workspaceId === auth.workspaceId && item.capabilityId === capability.id && item.active,
        );
        actions.push({
          capabilityId: capability.id,
          bundleId: bundle.id,
          name: capability.name,
          description: capability.description,
          riskLevel: capability.riskLevel,
          ownerApproved: handler !== undefined && this.checkOwnerApproval(handler, capability).valid,
          inputSchema: capability.inputSchema,
          permissions: capability.permissions.map((permission) => ({
            scope: permission.scope,
            requiresApproval: permission.requiresApproval,
          })),
          policy: resolveActionPolicy(this.findPolicy(auth.workspaceId, capability.id)),
          ...(handler
            ? {
                handler: {
                  id: handler.id,
                  method: handler.method,
                  url: handler.url,
                  active: handler.active,
                  updatedAt: handler.updatedAt,
                },
              }
            : {}),
        });
      }
    }
    return actions;
  }

  // ---------------------------------------------------------------- tasks, consent, execution

  private checkOwnerApproval(handler: ActionHandlerRecord, capability: CapabilityDefinition) {
    return verifyOwnerApproval(handler.approval, { capability, siteUrl: handler.url, now: this.clock() });
  }

  private requireOwnerApproval(handler: ActionHandlerRecord, capability: CapabilityDefinition): void {
    const approval = this.checkOwnerApproval(handler, capability);
    if (!approval.valid) {
      throw new XvoisError(
        "OWNER_APPROVAL_INVALID",
        `The owner approval of "${capability.id}" no longer applies. Register the handler again to approve it. ${approval.reasons.join(" ")}`,
      );
    }
  }

  /** Checks everything that must hold before a step may run, including the owner's approval of this exact capability. */
  private resolveStepContext(workspaceId: string, step: TaskStep): StepContext {
    const found = this.findCapability(workspaceId, step.capabilityId);
    if (!found) {
      throw new XvoisError("CAPABILITY_NOT_FOUND", `Capability "${step.capabilityId}" is not installed in this workspace.`);
    }
    const capability = found.capability;
    if (capability.invocation.kind !== "site_action") {
      throw new XvoisError("UNSUPPORTED_CAPABILITY", `Capability "${capability.id}" is not a site_action capability.`);
    }
    if (capability.riskLevel === "high") {
      throw new XvoisError("ACTION_FAILED", `High-risk capability "${capability.id}" cannot be executed.`);
    }
    const handler = this.state.handlers.find(
      (item) => item.workspaceId === workspaceId && item.capabilityId === capability.id && item.active,
    );
    if (!handler) {
      throw new XvoisError("ACTION_FAILED", `No active handler is registered for capability "${capability.id}".`);
    }
    this.requireOwnerApproval(handler, capability);
    const argsCheck = validateArguments(capability.inputSchema, step.args);
    if (!argsCheck.ok) throw new XvoisError("INVALID_ARGUMENTS", argsCheck.issues.join(" "));
    const policy = resolveActionPolicy(this.findPolicy(workspaceId, capability.id));
    const evaluation = evaluateActionPolicy(capability, step.args, policy);
    if (!evaluation.allowed) throw new XvoisError("ACTION_FAILED", evaluation.reasons.join(" "));
    return { capability, handler, policy };
  }

  private taskView(task: StoredTask): Task {
    const { pendingConsentId, ...rest } = task;
    const consent = pendingConsentId
      ? this.state.consents.find((item) => item.workspaceId === task.workspaceId && item.id === pendingConsentId)
      : undefined;
    const steps = rest.steps.map(({ runId: _runId, ...step }) => step);
    return clone({ ...rest, steps, ...(consent ? { pendingConsent: consent } : {}) });
  }

  async startTask(auth: AuthContext, input: StartTaskInput): Promise<Task> {
    this.requireWorkspace(auth);
    if (!isRecord(input)) throw new XvoisError("INVALID_ARGUMENTS", "Task request must be a JSON object.");
    const rawInput = input as Record<string, unknown>;
    const claim = rawInput.onBehalfOf ?? rawInput.requestedBy;
    if (claim !== undefined && (typeof claim !== "string" || claim.length > 120)) {
      throw new XvoisError("INVALID_ARGUMENTS", "onBehalfOf must be a string up to 120 characters.");
    }
    const onBehalfOf = claim?.trim() || undefined;
    const actor: Actor = { role: auth.role, tokenId: auth.tokenId, ...(onBehalfOf ? { onBehalfOf } : {}) };
    const rawIdempotencyKey = rawInput.idempotencyKey;
    let idempotencyKey: string | undefined;
    if (rawIdempotencyKey !== undefined) {
      if (typeof rawIdempotencyKey !== "string" || rawIdempotencyKey.trim() === "" || rawIdempotencyKey.length > 200) {
        throw new XvoisError("INVALID_ARGUMENTS", "idempotencyKey must be a non-empty string up to 200 characters.");
      }
      idempotencyKey = rawIdempotencyKey.trim();
    }
    const findDuplicate = () =>
      idempotencyKey === undefined
        ? undefined
        : this.state.tasks.find((item) => item.workspaceId === auth.workspaceId && item.idempotencyKey === idempotencyKey);
    const known = findDuplicate();
    if (known) return this.taskView(known);
    const rawSteps = rawInput.steps;
    if (!Array.isArray(rawSteps) || rawSteps.length === 0 || rawSteps.length > 20) {
      throw new XvoisError("INVALID_ARGUMENTS", "Task steps must be an array with 1-20 items.");
    }
    const steps: TaskStep[] = [];
    for (let index = 0; index < rawSteps.length; index += 1) {
      const rawStep = rawSteps[index];
      if (!isRecord(rawStep)) throw new XvoisError("INVALID_ARGUMENTS", `Step ${index} must be an object.`);
      const capabilityId = rawStep.capabilityId;
      if (typeof capabilityId !== "string" || capabilityId.trim() === "" || capabilityId.length > 200) {
        throw new XvoisError("INVALID_ARGUMENTS", `Step ${index} requires a capabilityId.`);
      }
      const args = rawStep.args === undefined ? {} : rawStep.args;
      if (!isRecord(args)) throw new XvoisError("INVALID_ARGUMENTS", `Step ${index} args must be an object.`);
      const step: TaskStep = { index, capabilityId, args: clone(args), status: "pending" };
      steps.push(step);
    }
    const now = this.clock();
    const task: StoredTask = {
      id: `task_${randomUUID()}`,
      workspaceId: auth.workspaceId,
      status: "running",
      steps,
      receipts: [],
      createdAt: now,
      updatedAt: now,
      requestedBy: auth.role,
      requestedByTokenId: auth.tokenId,
      ...(onBehalfOf ? { onBehalfOf } : {}),
      ...(idempotencyKey ? { idempotencyKey } : {}),
    };
    const started = this.transact(() => {
      // Another process may have stored the same idempotency key since the check above.
      const duplicate = findDuplicate();
      if (duplicate) return { taskId: duplicate.id, run: undefined };
      // Validate every step before the task is created so nothing runs partially.
      for (const step of steps) this.resolveStepContext(auth.workspaceId, step);
      this.state.tasks.push(task);
      this.addAudit({
        workspaceId: auth.workspaceId,
        action: "task.created",
        ...auditActor(actor),
        taskId: task.id,
        detail: `${steps.length} step(s) queued.`,
      });
      return { taskId: task.id, run: this.prepareNextStep(task, actor) };
    });
    await this.runSteps(started.run, actor);
    return this.getTask(auth, started.taskId);
  }

  private requestConsent(task: StoredTask, step: TaskStep, context: StepContext, actor: Actor): ConsentRecord {
    const now = this.clock();
    const expiresAt = new Date(Date.parse(now) + context.policy.consentTtlSeconds * 1000).toISOString();
    const consent: ConsentRecord = {
      id: `consent_${randomUUID()}`,
      workspaceId: task.workspaceId,
      taskId: task.id,
      stepIndex: step.index,
      capabilityId: context.capability.id,
      capabilityName: context.capability.name,
      args: clone(step.args),
      argsHash: hashActionArguments(step.args),
      status: "pending",
      createdAt: now,
      expiresAt,
      binding: bindConsent(context.handler, context.capability, context.policy),
      summary: {
        capabilityId: context.capability.id,
        capabilityName: context.capability.name,
        riskLevel: context.capability.riskLevel,
        arguments: clone(step.args),
        handler: { id: context.handler.id, method: context.handler.method, url: context.handler.url },
        ...(task.requestedBy ? { requestedBy: task.requestedBy } : {}),
        ...(task.onBehalfOf ? { onBehalfOf: task.onBehalfOf } : {}),
      },
    };
    this.state.consents.push(consent);
    step.status = "awaiting_consent";
    task.pendingConsentId = consent.id;
    task.status = "awaiting_consent";
    task.updatedAt = now;
    this.addAudit({
      workspaceId: task.workspaceId,
      action: "consent.requested",
      ...auditActor(actor),
      taskId: task.id,
      stepIndex: step.index,
      capabilityId: step.capabilityId,
      detail: `Consent ${consent.id} expires at ${consent.expiresAt}.`,
    });
    return consent;
  }

  /**
   * Moves a task to its next step: completes the task, asks for consent, or stores the step as running and
   * returns the run. Must be called inside `transact`, so a returned run is on disk before the handler is called.
   */
  private prepareNextStep(task: StoredTask, actor: Actor): StepRun | undefined {
    const step = task.steps.find((item) => item.status === "pending");
    if (!step) {
      if (task.steps.every((item) => item.status === "succeeded")) {
        const now = this.clock();
        task.status = "completed";
        task.completedAt = now;
        task.updatedAt = now;
        delete task.error;
        this.addAudit({
          workspaceId: task.workspaceId,
          action: "task.completed",
          ...auditActor(actor),
          taskId: task.id,
          detail: `All ${task.steps.length} step(s) succeeded.`,
        });
      }
      return undefined;
    }
    let context: StepContext;
    try {
      context = this.resolveStepContext(task.workspaceId, step);
    } catch (error) {
      if (!(error instanceof XvoisError)) throw error;
      this.failStep(task, step, { code: error.code, message: error.message }, actor);
      return undefined;
    }
    if (evaluateActionPolicy(context.capability, step.args, context.policy).requiresApproval) {
      this.requestConsent(task, step, context, actor);
      return undefined;
    }
    return this.beginStep(task, step, context, actor);
  }

  private failStep(task: StoredTask, step: TaskStep, error: TaskError, actor: Actor): void {
    const now = this.clock();
    const safeError = { code: error.code, message: redactText(error.message) };
    step.status = "failed";
    step.error = safeError;
    step.finishedAt = now;
    task.updatedAt = now;
    this.addAudit({
      workspaceId: task.workspaceId,
      action: "step.failed",
      ...auditActor(actor),
      taskId: task.id,
      stepIndex: step.index,
      capabilityId: step.capabilityId,
      detail: `${safeError.code}: ${safeError.message}`,
    });
    // A task that was canceled while its step was running stays canceled.
    if (task.status === "canceled") return;
    task.status = "failed";
    task.error = { ...safeError };
    task.completedAt = now;
    this.addAudit({
      workspaceId: task.workspaceId,
      action: "task.failed",
      ...auditActor(actor),
      taskId: task.id,
      detail: `${safeError.code}: ${safeError.message}`,
    });
  }

  /** Longest time that all attempts of one step can take. */
  private executionBudgetMs(context: StepContext): number {
    const timeoutMs = context.handler.timeoutMs ?? this.options.handlerTimeoutMs ?? DEFAULT_HANDLER_TIMEOUT_MS;
    return Math.max(1, context.policy.maxAttempts) * timeoutMs + EXECUTION_GRACE_MS;
  }

  /** Stores the step as running, signs the consent token if there is a consent, and builds the request. */
  private beginStep(task: StoredTask, step: TaskStep, context: StepContext, actor: Actor, consent?: ConsentRecord): StepRun | undefined {
    const now = this.clock();
    const idempotencyKey = `${task.id}:${step.index}`;
    const binding = bindConsent(context.handler, context.capability, context.policy);
    const argsHash = hashActionArguments(step.args);
    if (consent) {
      const { signer } = this.keys.get(task.workspaceId);
      const claims: ActionConsentClaims = {
        typ: "xvois-action-consent",
        keyId: signer.keyId,
        consentId: consent.id,
        workspaceId: task.workspaceId,
        taskId: task.id,
        stepIndex: step.index,
        capabilityId: context.capability.id,
        capabilityVersion: context.capability.version,
        capabilityFingerprint: binding.capabilityFingerprint,
        argsHash,
        handlerHash: binding.handlerHash,
        policyHash: binding.policyHash,
        method: context.handler.method,
        url: context.handler.url,
        idempotencyKey,
        issuedAt: now,
        // Counted from the decision: long enough for every allowed attempt, and no longer.
        expiresAt: new Date(Date.parse(now) + this.executionBudgetMs(context)).toISOString(),
        actor: actor.role,
      };
      consent.token = signer.signSync(claims);
    }
    let request: HandlerHttpRequest;
    try {
      request = buildHandlerRequest({
        handler: context.handler,
        capabilityId: context.capability.id,
        args: isRecord(step.args) ? step.args : {},
        taskId: task.id,
        stepIndex: step.index,
        idempotencyKey,
        ...(this.options.env ? { env: this.options.env } : {}),
      });
    } catch (error) {
      const code = error instanceof XvoisError ? error.code : "ACTION_FAILED";
      const message = error instanceof Error ? error.message : "Handler request could not be built.";
      this.failStep(task, step, { code, message }, actor);
      return undefined;
    }
    delete request.headers[CONSENT_HEADER];
    if (consent?.token) request.headers[CONSENT_HEADER] = consent.token;

    const runId = `run_${randomUUID()}`;
    step.status = "running";
    step.startedAt = now;
    step.runId = runId;
    this.runs.acquire(runId);
    task.status = "running";
    task.updatedAt = now;
    return {
      id: runId,
      taskId: task.id,
      stepIndex: step.index,
      request,
      maxAttempts: Math.max(1, context.policy.maxAttempts),
      capabilityFingerprint: binding.capabilityFingerprint,
      handlerHash: binding.handlerHash,
      argsHash,
      ...(consent?.token ? { consentId: consent.id, consentToken: consent.token } : {}),
    };
  }

  /** Calls the handler for a stored run, records the result, and continues until the task stops or needs consent. */
  private async runSteps(first: StepRun | undefined, actor: Actor): Promise<void> {
    let run = first;
    while (run) {
      const current: StepRun = run;
      try {
        const outcome = await this.callHandler(current);
        run = this.transact(() => {
          const task = this.state.tasks.find((item) => item.id === current.taskId);
          if (!task || !this.recordOutcome(task, current, outcome, actor)) return undefined;
          return this.prepareNextStep(task, actor);
        });
      } finally {
        // If the result could not be saved, the step is still stored as running and is settled as unknown.
        this.runs.release(current.id);
      }
    }
  }

  private async callHandler(run: StepRun): Promise<HandlerOutcome> {
    const startedMs = Date.now();
    let error: TaskError = { code: "ACTION_FAILED", message: "Handler invocation failed." };
    let timedOut = false;
    for (let attempt = 1; attempt <= run.maxAttempts; attempt += 1) {
      try {
        const response = await this.transport(run.request);
        if (response.status >= 200 && response.status < 300) {
          return { response, durationMs: Math.max(0, Date.now() - startedMs) };
        }
        error = { code: "ACTION_FAILED", message: `Handler returned HTTP ${response.status}.` };
        if (response.status < 500) break;
      } catch (cause) {
        const code = cause instanceof XvoisError ? cause.code : "ACTION_FAILED";
        error = { code, message: cause instanceof Error ? cause.message : "Handler invocation failed." };
        if (code === "FETCH_TIMEOUT") timedOut = true;
        if (code !== "FETCH_FAILED" && code !== "FETCH_TIMEOUT") break;
      }
    }
    return { error, timedOut };
  }

  /** Returns true when the task may continue with its next step. */
  private recordOutcome(task: StoredTask, run: StepRun, outcome: HandlerOutcome, actor: Actor): boolean {
    const step = task.steps.find((item) => item.index === run.stepIndex);
    if (!step) return false;
    const now = this.clock();
    // Only possible when the lock was lost, for example on a network drive: keep the evidence, change nothing else.
    const late = step.status !== "running" || step.runId !== run.id;
    if (!late) delete step.runId;
    if ("error" in outcome) {
      if (late) return false;
      // A clear error on a later attempt says nothing about the attempt that timed out.
      if (outcome.timedOut) this.markOutcomeUnknown(task, step, "The handler did not answer in time", actor);
      else this.failStep(task, step, outcome.error, actor);
      return false;
    }
    const { response, durationMs } = outcome;
    const { signer } = this.keys.get(task.workspaceId);
    const receiptId = `receipt_${randomUUID()}`;
    const bodySha256 = createHash("sha256").update(response.body, "utf8").digest("hex");
    const claims: ActionReceiptClaims = {
      typ: "xvois-action-receipt",
      keyId: signer.keyId,
      receiptId,
      workspaceId: task.workspaceId,
      taskId: task.id,
      stepIndex: step.index,
      capabilityId: step.capabilityId,
      capabilityFingerprint: run.capabilityFingerprint,
      argsHash: run.argsHash,
      handlerHash: run.handlerHash,
      idempotencyKey: run.request.idempotencyKey,
      httpStatus: response.status,
      bodySha256,
      receivedAt: now,
      ...(run.consentId && run.consentToken
        ? { consentId: run.consentId, consentTokenSha256: createHash("sha256").update(run.consentToken, "utf8").digest("hex") }
        : {}),
    };
    const receipt: ActionReceipt = {
      id: receiptId,
      taskId: task.id,
      stepIndex: step.index,
      handlerId: run.request.handlerId,
      capabilityId: step.capabilityId,
      httpStatus: response.status,
      contentType: response.contentType,
      bodyPreview: redactText(response.body).slice(0, 2000),
      bodySha256,
      receivedAt: now,
      durationMs,
      ...(run.consentId && run.consentToken ? { consentId: run.consentId, consentToken: run.consentToken } : {}),
      token: signer.signSync(claims),
    };
    task.receipts.push(receipt);
    task.updatedAt = now;
    if (!late) {
      step.status = "succeeded";
      step.finishedAt = now;
      step.receiptId = receipt.id;
    }
    this.addAudit({
      workspaceId: task.workspaceId,
      action: late ? "step.late_result" : "step.succeeded",
      ...auditActor(actor),
      taskId: task.id,
      stepIndex: step.index,
      capabilityId: step.capabilityId,
      detail: `Handler returned HTTP ${response.status}; receipt ${receipt.id}.`,
    });
    return !late && task.status === "running";
  }

  private markOutcomeUnknown(task: StoredTask, step: TaskStep, reason: string, actor: Actor): void {
    const now = this.clock();
    const error: TaskError = {
      code: "OUTCOME_UNVERIFIED",
      message: `${reason}, so it is not known whether the action happened. Ask the handler about idempotency key ${task.id}:${step.index}. The step will not run again.`,
    };
    if (step.runId) this.runs.discard(step.runId);
    delete step.runId;
    delete task.pendingConsentId;
    step.status = "outcome_unknown";
    step.error = error;
    step.finishedAt = now;
    task.status = "outcome_unknown";
    task.error = { ...error };
    task.updatedAt = now;
    task.completedAt = now;
    this.addAudit({
      workspaceId: task.workspaceId,
      action: "step.outcome_unknown",
      ...auditActor(actor),
      taskId: task.id,
      stepIndex: step.index,
      capabilityId: step.capabilityId,
      detail: `${error.code}: ${error.message}`,
    });
  }

  /** Finds steps whose process is gone. A step that another live process is running is left alone. */
  private settleLostRuns(): void {
    const lost = (step: TaskStep): boolean => step.status === "running" && !(step.runId && this.runs.isHeld(step.runId));
    if (!this.state.tasks.some((task) => task.steps.some(lost))) return;
    this.transact(() => {
      for (const task of this.state.tasks) {
        const step = task.steps.find(lost);
        if (step) this.markOutcomeUnknown(task, step, PROCESS_STOPPED, { role: "system" });
      }
    });
  }

  /** `onBehalfOf` is what the caller says about itself. The recorded actor is always the authenticated token. */
  async decideConsent(auth: AuthContext, consentId: string, decision: "approve" | "deny", onBehalfOf?: string): Promise<Task> {
    const claim = typeof onBehalfOf === "string" ? onBehalfOf.trim().slice(0, 120) : "";
    const actor: Actor = { role: auth?.role, tokenId: auth?.tokenId, ...(claim ? { onBehalfOf: claim } : {}) };
    // A refusal is returned and thrown afterwards, because throwing inside would undo what it saved.
    const result = this.transact(() => this.applyDecision(auth, consentId, decision, actor));
    if (result.refusal) throw result.refusal;
    await this.runSteps(result.run, actor);
    return this.getTask(auth, result.taskId);
  }

  private applyDecision(
    auth: AuthContext,
    consentId: string,
    decision: "approve" | "deny",
    actor: Actor,
  ): { taskId: string; run?: StepRun | undefined; refusal?: XvoisError } {
    this.requireOwner(auth);
    if (decision !== "approve" && decision !== "deny") {
      throw new XvoisError("INVALID_ARGUMENTS", "Decision must be approve or deny.");
    }
    const consent = this.state.consents.find((item) => item.workspaceId === auth.workspaceId && item.id === consentId);
    if (!consent) throw new XvoisError("NOT_FOUND", `Consent ${consentId} was not found.`);
    if (consent.status !== "pending") {
      throw new XvoisError("CONFLICT", `Consent ${consentId} is already ${consent.status}.`);
    }
    const task = this.state.tasks.find((item) => item.workspaceId === auth.workspaceId && item.id === consent.taskId);
    if (!task || task.pendingConsentId !== consent.id || task.status !== "awaiting_consent") {
      throw new XvoisError("CONFLICT", `Consent ${consentId} is not awaiting a decision.`);
    }
    const step = task.steps.find((item) => item.index === consent.stepIndex);
    if (!step) throw new XvoisError("CONFLICT", `Consent ${consentId} points to a missing step.`);

    const now = this.clock();
    const settle = (status: ConsentStatus, auditAction: string, detail: string): void => {
      consent.status = status;
      consent.decidedAt = now;
      consent.decidedBy = auth.role;
      consent.decidedByTokenId = auth.tokenId;
      if (actor.onBehalfOf) consent.onBehalfOf = actor.onBehalfOf;
      delete task.pendingConsentId;
      task.updatedAt = now;
      this.addAudit({
        workspaceId: task.workspaceId,
        action: auditAction,
        ...auditActor(actor),
        taskId: task.id,
        stepIndex: step.index,
        capabilityId: step.capabilityId,
        detail,
      });
    };

    if (Date.parse(now) >= Date.parse(consent.expiresAt)) {
      settle("expired", "consent.expired", `Consent ${consent.id} expired at ${consent.expiresAt}.`);
      this.failStep(task, step, { code: "CONSENT_EXPIRED", message: "Consent expired before a decision was made." }, actor);
      return { taskId: task.id, refusal: new XvoisError("CONSENT_EXPIRED", `Consent ${consentId} expired at ${consent.expiresAt}.`) };
    }

    if (decision === "deny") {
      settle("denied", "consent.denied", `Consent ${consent.id} denied.`);
      step.status = "denied";
      step.finishedAt = now;
      task.status = "canceled";
      task.completedAt = now;
      this.addAudit({
        workspaceId: task.workspaceId,
        action: "task.canceled",
        ...auditActor(actor),
        taskId: task.id,
        detail: "Task canceled after consent was denied.",
      });
      return { taskId: task.id };
    }

    let context: StepContext;
    try {
      context = this.resolveStepContext(task.workspaceId, step);
    } catch (error) {
      if (!(error instanceof XvoisError)) throw error;
      // Asking again would not help: the step cannot run until the owner fixes the cause.
      consent.cancelReason = redactText(error.message);
      settle("canceled", "consent.canceled", `Consent ${consent.id} canceled: ${consent.cancelReason}`);
      this.failStep(task, step, { code: error.code, message: error.message }, actor);
      return { taskId: task.id, refusal: error };
    }

    const changes = bindingChanges(consent.binding, bindConsent(context.handler, context.capability, context.policy));
    if (hashActionArguments(step.args) !== consent.argsHash) changes.push("arguments");
    if (changes.length > 0) {
      consent.cancelReason = `Changed since consent was requested: ${changes.join(", ")}.`;
      settle("canceled", "consent.canceled", `Consent ${consent.id} canceled. ${consent.cancelReason}`);
      const next = this.requestConsent(task, step, context, { role: "system" });
      return {
        taskId: task.id,
        refusal: new XvoisError("CONFLICT", `${consent.cancelReason} Nothing ran. Review and decide the new consent ${next.id}.`, {
          changes,
          consentId: next.id,
        }),
      };
    }

    settle("approved", "consent.approved", `Consent ${consent.id} approved; token bound to args hash ${consent.argsHash.slice(0, 12)}.`);
    return { taskId: task.id, run: this.beginStep(task, step, context, actor, consent) };
  }

  getTask(auth: AuthContext, taskId: string): Task {
    this.requireWorkspace(auth);
    this.settleLostRuns();
    const task = this.state.tasks.find((item) => item.workspaceId === auth.workspaceId && item.id === taskId);
    if (!task) throw new XvoisError("NOT_FOUND", `Task ${taskId} was not found.`);
    return this.taskView(task);
  }

  listTasks(auth: AuthContext): Task[] {
    this.requireWorkspace(auth);
    this.settleLostRuns();
    return this.state.tasks
      .filter((item) => item.workspaceId === auth.workspaceId)
      .slice()
      .reverse()
      .map((item) => this.taskView(item));
  }

  cancelTask(auth: AuthContext, taskId: string): Task {
    return this.transact(() => this.applyCancel(auth, taskId));
  }

  private applyCancel(auth: AuthContext, taskId: string): Task {
    this.requireWorkspace(auth);
    this.settleLostRuns();
    const task = this.state.tasks.find((item) => item.workspaceId === auth.workspaceId && item.id === taskId);
    if (!task) throw new XvoisError("NOT_FOUND", `Task ${taskId} was not found.`);
    if (task.status === "completed" || task.status === "failed" || task.status === "outcome_unknown") {
      throw new XvoisError("CONFLICT", `Task ${taskId} is already ${task.status}.`);
    }
    if (task.status === "canceled") return this.taskView(task);
    const now = this.clock();
    if (task.pendingConsentId) {
      const consent = this.state.consents.find((item) => item.workspaceId === task.workspaceId && item.id === task.pendingConsentId);
      if (consent && consent.status === "pending") {
        consent.status = "canceled";
        consent.decidedAt = now;
        consent.decidedBy = auth.role;
        consent.decidedByTokenId = auth.tokenId;
      }
      delete task.pendingConsentId;
    }
    for (const step of task.steps) {
      if (step.status === "pending" || step.status === "awaiting_consent") {
        step.status = "canceled";
        step.finishedAt = now;
      }
    }
    task.status = "canceled";
    task.updatedAt = now;
    task.completedAt = now;
    this.addAudit({
      workspaceId: task.workspaceId,
      action: "task.canceled",
      ...auditActor(auth),
      taskId: task.id,
      detail: "Task canceled by workspace member.",
    });
    this.save();
    return this.taskView(task);
  }

  // ---------------------------------------------------------------- quotes

  /** The newest bundle of every site. Older bundles are history: what they offered is no longer for sale. */
  private currentBundles(workspaceId: string): StoredBundleRecord[] {
    const newest = new Map<string, StoredBundleRecord>();
    for (const bundle of this.state.bundles) {
      if (bundle.workspaceId !== workspaceId) continue;
      const siteUrl = readSiteUrl(bundle);
      const site = siteUrl ? parseSiteDomain(siteUrl) : bundle.name;
      if (!newest.has(site)) newest.set(site, bundle);
    }
    return [...newest.values()];
  }

  private findOffer(
    workspaceId: string,
    offerId: string,
  ): { offer: Offer; siteUrl: string; approval?: OwnerApproval; bundle: StoredBundleRecord } | undefined {
    const matches = this.currentBundles(workspaceId).flatMap((bundle) => {
      const siteUrl = readSiteUrl(bundle);
      const loaded = loadBundleFromFiles(bundle.files);
      const offer = loaded.offers.find((item) => item.id === offerId);
      if (!offer || !siteUrl) return [];
      // An approval counts only when this workspace proved that it owns the site.
      const domain = parseSiteDomain(siteUrl);
      const verified = this.state.domains.some((item) => item.workspaceId === workspaceId && item.record.domain === domain);
      const approval = verified ? loaded.offerApprovals.find((item) => item.offerId === offerId)?.approval : undefined;
      return [{ offer, siteUrl, bundle, ...(approval ? { approval } : {}) }];
    });
    if (matches.length > 1) {
      throw new XvoisError("OFFER_DUPLICATE_ID", `Several sites in this workspace have an offer "${offerId}".`);
    }
    return matches[0];
  }

  private pruneQuotes(nowMs: number): boolean {
    const cutoff = nowMs - 60 * 60 * 1000;
    const kept = this.state.quotes.filter((item) => {
      const validMs = Date.parse(item.quote.validUntil);
      return !Number.isFinite(validMs) || validMs > cutoff;
    });
    if (kept.length === this.state.quotes.length) return false;
    this.state.quotes = kept;
    return true;
  }

  async issueQuote(auth: AuthContext, rawInput: unknown): Promise<Quote> {
    const workspace = this.requireWorkspace(auth);
    if (!isRecord(rawInput)) throw new XvoisError("INVALID_ARGUMENTS", "Quote request must be a JSON object.");
    const offerId = rawInput.offerId;
    if (typeof offerId !== "string" || offerId.trim() === "") {
      throw new XvoisError("INVALID_ARGUMENTS", "Quote request requires an offerId.");
    }
    const found = this.findOffer(auth.workspaceId, offerId.trim());
    if (!found) throw new XvoisError("OFFER_INVALID", `Offer "${offerId.trim()}" is not installed in this workspace.`);
    const { offer, siteUrl, approval, bundle } = found;
    const issuedAt = this.clock();
    const nowMs = Date.parse(issuedAt);
    const input: IssueQuoteInput = { offer, request: rawInput.request, siteUrl, approval, now: issuedAt, workspaceId: workspace.id };
    const signer = createHmacQuoteSigner(workspace.signingSecret);
    let quote: Quote;

    if (isDirectlyPriced(offer)) {
      quote = await issueQuote(input, signer);
    } else {
      const prepared = prepareQuote(input);
      const quoteId = `q_${randomUUID()}`;
      const quoteCapability = [...bundle.capabilities, ...bundle.heldBack].find(
        (capability) => capability.invocation.kind === "quote" && capability.invocation.offerId === offer.id,
      );
      if (!quoteCapability) {
        throw new XvoisError("QUOTE_OFFER_NOT_QUOTABLE", "This offer has no quote capability installed.");
      }
      const handler = this.state.handlers.find(
        (item) => item.workspaceId === auth.workspaceId && item.capabilityId === quoteCapability.id && item.active,
      );
      if (!handler) {
        throw new XvoisError("QUOTE_OFFER_NOT_QUOTABLE", "This offer requires an owner handler to quote.");
      }
      this.requireOwnerApproval(handler, quoteCapability);
      const handlerRequest = buildHandlerRequest({
        handler,
        capabilityId: quoteCapability.id,
        args: prepared.base.request.args,
        taskId: quoteId,
        stepIndex: 0,
        idempotencyKey: `quote:${quoteId}`,
        ...(this.options.allowLoopback !== undefined ? { allowLoopback: this.options.allowLoopback } : {}),
        ...(this.options.env ? { env: this.options.env } : {}),
      });
      let handlerResponse: HandlerHttpResponse;
      try {
        handlerResponse = await this.transport(handlerRequest);
      } catch (error) {
        throw new XvoisError("QUOTE_INVALID", `Quote handler failed: ${error instanceof Error ? error.message : "unknown error"}`);
      }
      if (handlerResponse.status < 200 || handlerResponse.status >= 300) {
        throw new XvoisError("QUOTE_INVALID", `Quote handler returned HTTP ${handlerResponse.status}.`);
      }
      let body: unknown;
      try {
        body = JSON.parse(handlerResponse.body) as unknown;
      } catch {
        throw new XvoisError("QUOTE_INVALID", "Quote handler returned invalid JSON.");
      }
      if (isRecord(body) && isRecord(body.quote)) body = body.quote;
      if (!isRecord(body) || !Array.isArray(body.lineItems) || !isRecord(body.totals)) {
        throw new XvoisError("QUOTE_INVALID", "Quote handler must return lineItems and totals.");
      }
      const handlerTerms = isRecord(body.terms) ? body.terms : {};
      const notes = Array.isArray(handlerTerms.notes)
        ? handlerTerms.notes.filter((note): note is string => typeof note === "string")
        : [...offer.terms.notes];
      const cancellation =
        typeof handlerTerms.cancellation === "string" && handlerTerms.cancellation ? handlerTerms.cancellation : offer.terms.cancellation;
      const fulfillmentEstimate =
        typeof handlerTerms.fulfillmentEstimate === "string" && handlerTerms.fulfillmentEstimate
          ? handlerTerms.fulfillmentEstimate
          : offer.terms.fulfillment?.estimateText;
      const conditions = Array.isArray(body.conditions)
        ? body.conditions.filter((condition): condition is string => typeof condition === "string")
        : [];
      const lineItems = body.lineItems.map((line: unknown) =>
        isRecord(line) && line.kind === "item" ? { billingUnit: offer.price.billingUnit, ...line } : line,
      ) as Quote["lineItems"];
      try {
        quote = await signQuote(
          {
            ...prepared.base,
            quoteId,
            // Only priceOffer may call a quote firm. XVOIS cannot check a price that the seller's service worked out.
            priceBasis: "indicative",
            basisReasons: [...prepared.approval.reasons, "The seller's own service worked out this price, and XVOIS did not check it."],
            lineItems,
            totals: body.totals as Quote["totals"],
            terms: {
              ...(cancellation ? { cancellation } : {}),
              ...(fulfillmentEstimate ? { fulfillmentEstimate } : {}),
              notes,
            },
            conditions,
          },
          signer,
        );
      } catch (error) {
        throw new XvoisError("QUOTE_INVALID", `Quote draft is invalid: ${error instanceof Error ? error.message : "invalid quote"}`);
      }
    }

    const validation = validateQuote(quote, { now: issuedAt, offer, secret: workspace.signingSecret });
    if (!validation.valid) {
      throw new XvoisError("QUOTE_INVALID", validation.reasons.join(" ") || "The quote is invalid.");
    }
    this.transact(() => {
      this.pruneQuotes(nowMs);
      this.state.quotes.push({ workspaceId: auth.workspaceId, quote });
      this.addAudit({
        workspaceId: auth.workspaceId,
        action: "quote.issued",
        actor: auth.role,
        detail: `Issued quote ${quote.quoteId} for offer ${offer.id} at ${quote.totals.total.amount} ${quote.totals.total.currency}.`,
      });
    });
    return clone(quote);
  }

  getQuote(auth: AuthContext, quoteId: string): Quote {
    const workspace = this.requireWorkspace(auth);
    const nowMs = Date.parse(this.clock());
    if (Number.isFinite(nowMs) && this.pruneQuotes(nowMs)) this.save();
    const record = this.state.quotes.find((item) => item.workspaceId === workspace.id && item.quote.quoteId === quoteId);
    if (!record) throw new XvoisError("NOT_FOUND", `Quote ${quoteId} was not found.`);
    return clone(record.quote);
  }

  getConsent(auth: AuthContext, consentId: string): ConsentRecord {
    this.requireWorkspace(auth);
    const consent = this.state.consents.find((item) => item.workspaceId === auth.workspaceId && item.id === consentId);
    if (!consent) throw new XvoisError("NOT_FOUND", `Consent ${consentId} was not found.`);
    return clone(consent);
  }

  listConsents(auth: AuthContext, status?: ConsentStatus): ConsentRecord[] {
    this.requireWorkspace(auth);
    if (status !== undefined && !CONSENT_STATUSES.has(status)) {
      throw new XvoisError("INVALID_ARGUMENTS", `Consent status "${String(status)}" is not supported.`);
    }
    return this.state.consents
      .filter((item) => item.workspaceId === auth.workspaceId && (status === undefined || item.status === status))
      .slice()
      .reverse()
      .map((item) => clone(item));
  }

  listAudit(auth: AuthContext, limit = 100): AuditEntry[] {
    this.requireWorkspace(auth);
    const bounded = Number.isFinite(limit) ? Math.max(1, Math.min(500, Math.floor(limit))) : 100;
    return this.state.audit
      .filter((item) => item.workspaceId === auth.workspaceId)
      .slice(-bounded)
      .reverse()
      .map((item) => ({ ...item }));
  }
}
