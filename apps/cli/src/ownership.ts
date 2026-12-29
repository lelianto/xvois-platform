import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { buildAgentBundle, type CapabilityDefinition, type Offer } from "@xvois/compiler";
import { buildOawArtifacts } from "@xvois/protocol-adapters";
import {
  createGuardedFetchText,
  createOfferApproval,
  createOwnerApproval,
  createTxtLookup,
  ownerConfirmCapability,
  parseDomainVerificationRecord,
  parseOfferApprovals,
  parsePageApprovals,
  verifyDnsTxtDomain,
  verifyWellKnownDomain,
  type DomainVerificationMethod,
  type DomainVerificationRecord,
  type FetchText,
  type GateResult,
  type OfferApprovalEntry,
  type OwnerApproval,
  type PageApprovalEntry,
  type TxtLookup,
} from "@xvois/trust";
import { applyOfferApprovals } from "@xvois/onboarding/compile";
import { loadBundleFromFiles } from "@xvois/runtime";
import { XvoisError } from "@xvois/shared";

export const DEFAULT_OFFER_APPROVAL_DAYS = 30;

export interface VerifyDomainOptions {
  siteUrl: string;
  token: string;
  method?: DomainVerificationMethod;
  now?: string;
  allowLoopback?: boolean;
  fetchText?: FetchText;
  lookupTxt?: TxtLookup;
}

/** Verifies domain ownership with either the well-known file or DNS TXT challenge. */
export async function verifyDomain(options: VerifyDomainOptions): Promise<DomainVerificationRecord> {
  const { siteUrl, token, now, allowLoopback = false } = options;
  if (options.method === "dns-txt") {
    return verifyDnsTxtDomain({ siteUrl, token, now, lookupTxt: options.lookupTxt ?? createTxtLookup() });
  }
  const fetchText = options.fetchText ?? createGuardedFetchText({ allowLoopback });
  return verifyWellKnownDomain({ siteUrl, token, now, allowLoopback, fetchText });
}

export async function readDomainVerificationFile(path: string): Promise<DomainVerificationRecord> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(resolve(path), "utf8")) as unknown;
  } catch {
    throw new XvoisError("DOMAIN_VERIFICATION_FAILED", `Domain verification record is not valid JSON: ${path}`);
  }
  return parseDomainVerificationRecord(parsed);
}

/** Reads the offer approvals of an earlier compile. Returns undefined when nothing was approved there. */
export function readOfferApprovals(bundleDir: string): Promise<OfferApprovalEntry[] | undefined> {
  return readApprovalFile(bundleDir, "offer-approvals.json", parseOfferApprovals);
}

/** The same for the pages the agent may quote. */
export function readPageApprovals(bundleDir: string): Promise<PageApprovalEntry[] | undefined> {
  return readApprovalFile(bundleDir, "page-approvals.json", parsePageApprovals);
}

async function readApprovalFile<T>(bundleDir: string, name: string, parse: (input: unknown) => T[]): Promise<T[] | undefined> {
  let raw: string;
  try {
    raw = await readFile(resolve(bundleDir, name), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    return parse(JSON.parse(raw));
  } catch (error) {
    if (error instanceof XvoisError) throw error;
    throw new XvoisError("VALIDATION_FAILED", `${name} is not valid JSON.`);
  }
}

async function readBundleFiles(root: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  const entries = await readdir(root, { withFileTypes: true, recursive: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const fullPath = resolve(entry.parentPath, entry.name);
    const key = relative(root, fullPath).split(sep).join("/");
    if (key.startsWith("..")) continue;
    files[key] = await readFile(fullPath, "utf8");
  }
  return files;
}

async function writeBundleFiles(root: string, files: Record<string, string>): Promise<void> {
  for (const [relativePath, content] of Object.entries(files)) {
    const target = resolve(root, relativePath);
    if (target !== root && !target.startsWith(`${root}${sep}`)) continue;
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
}

export interface ApproveBundleOptions {
  bundleDir: string;
  /** Id of a capability or of an offer. The quote capability of an offer stands for that offer. */
  capabilityId: string;
  owner: string;
  domainVerification: DomainVerificationRecord;
  now?: string;
  requiresApproval?: boolean;
  /** How long the owner stands behind an offer price. Default 30 days. */
  validDays?: number;
}

export interface ApproveBundleResult {
  capability: CapabilityDefinition;
  /** Set when an offer was approved: whether agents can now ask for its quote. */
  offer?: { id: string; validUntil: string; quote: GateResult };
  approval: OwnerApproval;
  bundleDir: string;
}

interface StoredApproval {
  capabilityId: string;
  approval: OwnerApproval;
}

/**
 * Confirms one offer, or one held-back (or published low-risk) capability, in a bundle directory after
 * domain-verified owner approval, then regenerates the bundle artifacts atomically enough
 * that no file is touched when validation fails.
 */
export async function approveBundleCapability(options: ApproveBundleOptions): Promise<ApproveBundleResult> {
  const root = resolve(options.bundleDir);
  const files = await readBundleFiles(root);
  const bundle = loadBundleFromFiles(files);
  if (bundle.issues.length > 0) {
    throw new XvoisError("VALIDATION_FAILED", `Bundle has invalid capabilities: ${bundle.issues.join(" ")}`);
  }
  const rawManifest = JSON.parse(files["agent-manifest.json"] ?? "{}") as {
    xvois?: { site?: { url?: unknown; title?: unknown }; generatedAt?: unknown; bundleVersion?: unknown };
  };
  const siteUrl = typeof rawManifest.xvois?.site?.url === "string" ? rawManifest.xvois.site.url : "";
  if (!siteUrl) throw new XvoisError("VALIDATION_FAILED", "Bundle manifest has no site URL to bind owner approval to.");
  const siteTitle = typeof rawManifest.xvois?.site?.title === "string" ? rawManifest.xvois.site.title : siteUrl;

  const now = options.now ?? new Date().toISOString();
  const rebuild = (change: { capabilities: CapabilityDefinition[]; publishedIds: Set<string>; offers: Offer[] }) =>
    buildOawArtifacts(
      buildAgentBundle({
        site: { url: siteUrl, title: siteTitle },
        capabilities: change.capabilities,
        publishable: (item) => change.publishedIds.has(item.id),
        offers: change.offers,
        generatedAt: typeof rawManifest.xvois?.generatedAt === "string" ? rawManifest.xvois.generatedAt : now,
        ...(typeof rawManifest.xvois?.bundleVersion === "string" ? { bundleVersion: rawManifest.xvois.bundleVersion } : {}),
      }),
    ).files;
  const publishedIds = new Set(bundle.capabilities.map((item) => item.id));

  const capability = [...bundle.capabilities, ...bundle.heldBack].find((item) => item.id === options.capabilityId);
  const offerId = capability?.invocation.kind === "quote" ? capability.invocation.offerId : options.capabilityId;
  const offer = bundle.offers.find((item) => item.id === offerId);
  if (offer) {
    const days = options.validDays ?? DEFAULT_OFFER_APPROVAL_DAYS;
    const approval = createOfferApproval({
      offer,
      siteUrl,
      owner: options.owner,
      domainVerification: options.domainVerification,
      now,
      expiresAt: new Date(Date.parse(now) + days * 86_400_000).toISOString(),
      requiresApproval: options.requiresApproval,
    });
    const applied = await applyOfferApprovals([offer], [{ offerId: offer.id, approval }], { siteUrl, now });
    const approved = applied.approved[0];
    if (!approved) throw new XvoisError("OWNER_APPROVAL_INVALID", applied.dropped.flatMap((item) => item.reasons).join(" "));
    if (approved.gate.ok) publishedIds.add(approved.capability.id);
    else publishedIds.delete(approved.capability.id);
    const others = [...bundle.capabilities, ...bundle.heldBack].filter((item) => item.id !== approved.capability.id);
    await writeBundleFiles(root, {
      ...rebuild({
        capabilities: [...others, approved.capability],
        publishedIds,
        offers: bundle.offers.map((item) => (item.id === offer.id ? approved.offer : item)),
      }),
      "offer-approvals.json": JSON.stringify(
        [...bundle.offerApprovals.filter((item) => item.offerId !== offer.id), { offerId: offer.id, approval }],
        null,
        2,
      ),
    });
    return {
      capability: approved.capability,
      approval,
      bundleDir: root,
      offer: { id: offer.id, validUntil: approved.offer.validUntil, quote: approved.gate },
    };
  }
  if (!capability) {
    throw new XvoisError("CAPABILITY_NOT_FOUND", `Capability or offer "${options.capabilityId}" is not present in this bundle.`);
  }
  const approval = createOwnerApproval({
    capability,
    siteUrl,
    owner: options.owner,
    domainVerification: options.domainVerification,
    now,
    requiresApproval: options.requiresApproval,
  });
  const confirmed = ownerConfirmCapability(capability, approval, { siteUrl, now });

  const artifacts = rebuild({
    capabilities: [...bundle.capabilities, ...bundle.heldBack].map((item) => (item.id === confirmed.id ? confirmed : item)),
    publishedIds,
    offers: bundle.offers,
  });
  let approvals: StoredApproval[] = [];
  if (files["owner-approvals.json"]) {
    try {
      const parsed = JSON.parse(files["owner-approvals.json"]) as unknown;
      if (Array.isArray(parsed)) approvals = parsed.filter((item): item is StoredApproval => typeof item === "object" && item !== null);
    } catch {
      throw new XvoisError("VALIDATION_FAILED", "owner-approvals.json is not valid JSON.");
    }
  }
  approvals = approvals.filter((item) => item.capabilityId !== confirmed.id);
  approvals.push({ capabilityId: confirmed.id, approval });

  const nextFiles: Record<string, string> = {
    ...files,
    ...artifacts,
    "owner-approvals.json": JSON.stringify(approvals, null, 2),
  };
  await writeBundleFiles(root, nextFiles);
  return { capability: confirmed, approval, bundleDir: root };
}
