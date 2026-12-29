import { cp, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { isDirectlyPriced } from "@xvois/compiler";
import { approvedContent, loadBundleDirectory, type LoadedBundle } from "@xvois/runtime";
import { XvoisError } from "@xvois/shared";
import { createPageApproval, parseSiteDomain, type DomainVerificationRecord } from "@xvois/trust";
import { approveBundleCapability, DEFAULT_OFFER_APPROVAL_DAYS } from "./ownership.js";
import { compileSite, type CompiledSite, type CompileOptions } from "./pipeline.js";

function siteUrlOf(bundle: LoadedBundle): string {
  const url = bundle.manifest.xvois?.site?.url;
  if (!url) throw new XvoisError("VALIDATION_FAILED", "Bundle manifest has no site URL.");
  if (bundle.issues.length > 0) throw new XvoisError("VALIDATION_FAILED", `The bundle is not valid: ${bundle.issues.join(" ")}`);
  return url;
}

export interface ApproveAgentOptions {
  bundleDir: string;
  owner: string;
  domainVerification: DomainVerificationRecord;
  /** Also approves every fixed price. Without it, the owner approves prices one by one. */
  includePrices?: boolean;
  validDays?: number;
  now?: string;
}

/** The owner of a verified domain lets the agent quote the pages of this bundle, and its prices when asked for. */
export async function approveAgent(options: ApproveAgentOptions): Promise<{ pages: string[]; offerIds: string[]; expiresAt: string }> {
  const root = resolve(options.bundleDir);
  const bundle = await loadBundleDirectory(root);
  const siteUrl = siteUrlOf(bundle);
  const now = options.now ?? new Date().toISOString();
  const validDays = options.validDays ?? DEFAULT_OFFER_APPROVAL_DAYS;
  const expiresAt = new Date(Date.parse(now) + validDays * 86_400_000).toISOString();
  const domain = parseSiteDomain(siteUrl);
  const pages = bundle.pages.filter((page) => parseSiteDomain(page.url) === domain);
  const { owner, domainVerification } = options;
  const approvals = pages.map((page) => ({
    url: page.url,
    approval: createPageApproval({ page, siteUrl, owner, domainVerification, now, expiresAt }),
  }));
  const offers = options.includePrices ? bundle.offers.filter(isDirectlyPriced) : [];
  if (approvals.length + offers.length === 0) {
    throw new XvoisError("VALIDATION_FAILED", "This bundle has nothing to approve. Compile the site again.");
  }
  if (approvals.length > 0) await writeFile(join(root, "page-approvals.json"), JSON.stringify(approvals, null, 2), "utf8");
  for (const { id } of offers) {
    await approveBundleCapability({ bundleDir: root, capabilityId: id, owner, domainVerification, now, validDays });
  }
  return { pages: pages.map(({ url }) => url), offerIds: offers.map(({ id }) => id), expiresAt };
}

/** Puts an approved bundle in the sellers folder under its domain. The server then serves it without a restart. */
export async function publishAgent(options: {
  bundleDir: string;
  sellersDir: string;
  now?: string;
}): Promise<{ domain: string; dir: string }> {
  const source = resolve(options.bundleDir);
  const bundle = await loadBundleDirectory(source);
  const siteUrl = siteUrlOf(bundle);
  const { offers, pages } = approvedContent(bundle, { siteUrl, now: options.now ?? new Date().toISOString() });
  if (offers.length + pages.length === 0) {
    throw new XvoisError("OWNER_APPROVAL_INVALID", "Nothing in this bundle has a valid owner approval. Run xvois approve-agent first.");
  }
  const domain = parseSiteDomain(siteUrl);
  const dir = join(resolve(options.sellersDir), domain);
  if (dir === source) return { domain, dir };
  // The server skips names that are not domains, so it never sees a half-written copy.
  const staged = join(resolve(options.sellersDir), `.${domain}.new`);
  await rm(staged, { recursive: true, force: true });
  await cp(source, staged, { recursive: true });
  await rm(dir, { recursive: true, force: true });
  await rename(staged, dir);
  return { domain, dir };
}

export interface RefreshResult {
  domain: string;
  /** `kept` means the site could not be read, so the earlier data stays until it runs out. */
  status: "updated" | "kept";
  /** What changed and now waits for the owner, or why the site could not be read. */
  notes: string[];
}

async function refreshOne(dir: string, domain: string, compile: CompileOptions): Promise<RefreshResult> {
  const kept = (note: string): RefreshResult => ({ domain, status: "kept", notes: [note] });
  let bundle: LoadedBundle;
  let result: CompiledSite;
  try {
    bundle = await loadBundleDirectory(dir);
    result = await compileSite(siteUrlOf(bundle), {
      ...compile,
      maxPages: Math.max(compile.maxPages ?? 5, bundle.pages.length),
      offerApprovals: bundle.offerApprovals,
      pageApprovals: bundle.pageApprovals,
    });
  } catch (error) {
    return kept(error instanceof Error ? error.message : "The site could not be read.");
  }
  // A page that failed to load is not a page that changed. Dropping its approval would need the owner again.
  const needed = new Set([
    ...bundle.pageApprovals.map(({ url }) => url),
    ...bundle.offers.filter(({ id }) => bundle.offerApprovals.some(({ offerId }) => offerId === id)).map(({ source }) => source.url),
  ]);
  const failed = result.crawl.skipped.find(({ url, reason }) => needed.has(url) && reason !== "ROBOTS_DISALLOWED");
  if (failed) return kept(`${failed.url} could not be read: ${failed.reason}`);
  if (!result.artifactCheck.ok) return kept(result.artifactCheck.issues.join("; "));

  for (const [path, content] of Object.entries(result.artifacts)) {
    const target = join(dir, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(`${target}.new`, content, "utf8");
    await rename(`${target}.new`, target);
  }
  return {
    domain,
    status: "updated",
    notes: [
      ...result.droppedApprovals.map(({ offerId, reasons }) => `Price ${offerId}: ${reasons.join(" ")}`),
      ...result.droppedPageApprovals.map(({ url, reasons }) => `Page ${url}: ${reasons.join(" ")}`),
    ],
  };
}

/** Reads every published site again. A price or page that changed loses its approval, so the agent stops saying it. */
export async function refreshAgents(options: { sellersDir: string; compile?: CompileOptions }): Promise<RefreshResult[]> {
  const root = resolve(options.sellersDir);
  const results: RefreshResult[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    results.push(await refreshOne(join(root, entry.name), entry.name, options.compile ?? {}));
  }
  return results;
}
