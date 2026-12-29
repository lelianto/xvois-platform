import { createHash } from "node:crypto";
import { z } from "zod";
import { XvoisError } from "@xvois/shared";
import { canonicalStringify } from "./canonical.js";
import {
  checkApprovalScope,
  createApprovalRecord,
  parseSiteDomain,
  type ApprovalRecordInput,
  type OwnerApproval,
  type OwnerApprovalCheck,
} from "./ownership.js";
import { approvalRecordSchema } from "./pricing.js";

/** One page as it was read from the site. An agent may quote it only after the owner approved this exact text. */
export const sitePageSchema = z.object({
  url: z.url(),
  title: z.string(),
  text: z.string().min(1),
  observedAt: z.iso.datetime(),
});
export type SitePage = z.infer<typeof sitePageSchema>;

const PAGE_VERSION = "1";

/** Covers what a reader sees. A newer reading of an unchanged page keeps its approval. */
export function sitePageFingerprint({ url, title, text }: SitePage): string {
  return createHash("sha256").update(canonicalStringify({ url, title, text }), "utf8").digest("hex");
}

/** Records that the owner of a verified domain lets the agent quote this page. */
export function createPageApproval({ page, ...input }: ApprovalRecordInput & { page: SitePage }): OwnerApproval {
  return createApprovalRecord({ id: page.url, version: PAGE_VERSION, fingerprint: sitePageFingerprint(page) }, input);
}

export function verifyPageApproval(
  page: SitePage,
  approval: OwnerApproval | undefined,
  options: { siteUrl: string; now: string },
): OwnerApprovalCheck {
  if (!approval) return { valid: false, reasons: ["The owner has not approved this page."] };
  const reasons: string[] = [];
  if (approval.capabilityId !== page.url) reasons.push("The approval is for another page.");
  if (approval.capabilityFingerprint !== sitePageFingerprint(page)) reasons.push("The page changed after the owner approved it.");
  if (parseSiteDomain(page.url) !== parseSiteDomain(options.siteUrl)) reasons.push("The page is on another domain.");
  reasons.push(...checkApprovalScope(approval, options));
  return { valid: reasons.length === 0, reasons };
}

const pageApprovalsSchema = z.array(z.object({ url: z.url(), approval: approvalRecordSchema }));
export type PageApprovalEntry = z.infer<typeof pageApprovalsSchema>[number];

function parseFile<T>(schema: z.ZodType<T>, input: unknown, name: string): T {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  const detail = parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ");
  throw new XvoisError("VALIDATION_FAILED", `${name} is invalid: ${detail}`);
}

/** Reads the content of `pages.json`. */
export const parseSitePages = (input: unknown): SitePage[] => parseFile(z.array(sitePageSchema), input, "pages.json");

/** Reads the content of `page-approvals.json`. */
export const parsePageApprovals = (input: unknown): PageApprovalEntry[] => parseFile(pageApprovalsSchema, input, "page-approvals.json");
