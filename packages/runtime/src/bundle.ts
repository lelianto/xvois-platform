import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { capabilitySchema, offerSchema } from "@xvois/compiler";
import { XvoisError } from "@xvois/shared";
import {
  parseOfferApprovals,
  parsePageApprovals,
  parseSitePages,
  type OfferApprovalEntry,
  type PageApprovalEntry,
  type SitePage,
} from "@xvois/trust";
import type { CapabilityDefinition, Offer } from "@xvois/compiler";

export interface LoadedManifest {
  name: string;
  front_man: string;
  hocon: string;
  xvois?: {
    schemaVersion?: string;
    bundleVersion?: string;
    generatedAt?: string;
    site?: { url?: string; title?: string };
  };
}

export interface LoadedBundle {
  manifest: LoadedManifest;
  capabilities: CapabilityDefinition[];
  heldBack: CapabilityDefinition[];
  /** Offers from offers.json. Empty when a bundle was written before offers existed. */
  offers: Offer[];
  /** Owner approvals from offer-approvals.json. Empty when no offer was approved. */
  offerApprovals: OfferApprovalEntry[];
  /** Page texts from pages.json. An agent may quote only those with a valid entry in `pageApprovals`. */
  pages: SitePage[];
  pageApprovals: PageApprovalEntry[];
  issues: string[];
}

function parseJsonFile(files: Record<string, string>, path: string): unknown {
  const raw = files[path];
  if (raw === undefined) {
    throw new XvoisError("VALIDATION_FAILED", `Bundle file is missing: ${path}`);
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new XvoisError("VALIDATION_FAILED", `Bundle file is not valid JSON: ${path}`);
  }
}

function parseCapabilityList(input: unknown, label: string, issues: string[]): CapabilityDefinition[] {
  if (!Array.isArray(input)) {
    issues.push(`${label} is not an array.`);
    return [];
  }
  const result: CapabilityDefinition[] = [];
  for (const item of input) {
    const parsed = capabilitySchema.safeParse(item);
    if (parsed.success) result.push(parsed.data);
    else
      issues.push(
        `${label}: invalid capability (${parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ")}).`,
      );
  }
  return result;
}

function parseOfferList(input: unknown, issues: string[]): Offer[] {
  if (input === undefined) return [];
  if (!Array.isArray(input)) {
    issues.push("offers.json must be an array.");
    return [];
  }
  const result: Offer[] = [];
  for (const item of input) {
    const parsed = offerSchema.safeParse(item);
    if (parsed.success) result.push(parsed.data);
    else
      issues.push(
        `offers.json: invalid offer (${parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ")}).`,
      );
  }
  return result;
}

/** Loads a published bundle from its public files and validates every capability and offer. */
export function loadBundleFromFiles(files: Record<string, string>): LoadedBundle {
  const manifestRaw = parseJsonFile(files, "agent-manifest.json");
  if (typeof manifestRaw !== "object" || manifestRaw === null || Array.isArray(manifestRaw)) {
    throw new XvoisError("VALIDATION_FAILED", "agent-manifest.json must be a JSON object.");
  }
  const manifestRecord = manifestRaw as Record<string, unknown>;
  if (typeof manifestRecord.name !== "string" || typeof manifestRecord.front_man !== "string" || typeof manifestRecord.hocon !== "string") {
    throw new XvoisError("VALIDATION_FAILED", "agent-manifest.json is missing name, front_man, or hocon.");
  }

  const snapshot = parseJsonFile(files, "capabilities.json");
  if (typeof snapshot !== "object" || snapshot === null || Array.isArray(snapshot)) {
    throw new XvoisError("VALIDATION_FAILED", "capabilities.json must be a JSON object.");
  }
  const record = snapshot as Record<string, unknown>;
  const issues: string[] = [];
  const capabilities = parseCapabilityList(record.published, "published", issues);
  const heldBack = parseCapabilityList(record.heldBack, "heldBack", issues);
  const offers = parseOfferList(files["offers.json"] !== undefined ? parseJsonFile(files, "offers.json") : undefined, issues);

  function optionalFile<T>(path: string, parse: (input: unknown) => T[]): T[] {
    if (files[path] === undefined) return [];
    try {
      return parse(parseJsonFile(files, path));
    } catch (error) {
      issues.push(error instanceof Error ? error.message : `${path} is invalid.`);
      return [];
    }
  }
  const offerApprovals = optionalFile("offer-approvals.json", parseOfferApprovals);
  const pages = optionalFile("pages.json", parseSitePages);
  const pageApprovals = optionalFile("page-approvals.json", parsePageApprovals);

  const xvois =
    typeof manifestRecord.xvois === "object" && manifestRecord.xvois !== null
      ? (manifestRecord.xvois as LoadedManifest["xvois"])
      : undefined;
  return {
    manifest: {
      name: manifestRecord.name,
      front_man: manifestRecord.front_man,
      hocon: manifestRecord.hocon,
      ...(xvois ? { xvois } : {}),
    },
    capabilities,
    heldBack,
    offers,
    offerApprovals,
    pages,
    pageApprovals,
    issues,
  };
}

/** Reads the public bundle files from a folder written by `xvois compile`. */
export async function loadBundleDirectory(directory: string): Promise<LoadedBundle> {
  const root = resolve(directory);
  const files: Record<string, string> = {};
  for (const relative of [
    "agent-manifest.json",
    "capabilities.json",
    "offers.json",
    "offer-approvals.json",
    "pages.json",
    "page-approvals.json",
  ]) {
    try {
      files[relative] = await readFile(resolve(root, relative), "utf8");
    } catch {
      // loadBundleFromFiles reports the missing file with a typed error.
    }
  }
  return loadBundleFromFiles(files);
}
