import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { buildAgentBundle, discoverCapabilities, extractPage } from "@xvois/compiler";
import { buildOawArtifacts } from "@xvois/protocol-adapters";
import { verifyWellKnownDomain } from "@xvois/trust";
import { XVOIS_VERSION } from "@xvois/shared";
import { writeArtifactFiles } from "./fixture-utils.js";

const execFileAsync = promisify(execFile);
const NOW = "2026-01-01T00:00:00.000Z";
const SITE_URL = "https://tours.example/";
const TOKEN = "xvois-token-0123456789abcdef";
const HTML = `<html><head><title>Tours</title></head><body><h1>Tours</h1><p>Daily tours at 10:00.</p>
<form action="/book" method="post"><input name="name"></form></body></html>`;

async function runCli(args: string[]): Promise<{ stdout: string; stderr: string }> {
  const result = await execFileAsync(process.execPath, ["--import", "tsx", "apps/cli/src/main.ts", ...args], {
    cwd: process.cwd(),
    windowsHide: true,
  });
  return { stdout: result.stdout, stderr: result.stderr };
}

describe("CLI smoke tests", () => {
  it("prints the package version from the single version source", async () => {
    const { stdout } = await runCli(["version"]);
    expect(stdout.trim()).toBe(`xvois ${XVOIS_VERSION}`);
  }, 15000);

  it("prints deterministic domain verification instructions and JSON", async () => {
    const { stdout } = await runCli(["domain-token", SITE_URL, "--token", TOKEN, "--method", "dns-txt", "--json"]);
    const challenge = JSON.parse(stdout) as { domain: string; method: string; token: string; dnsRecordName: string };
    expect(challenge).toMatchObject({
      domain: "tours.example",
      method: "dns-txt",
      token: TOKEN,
      dnsRecordName: "_xvois-challenge.tours.example",
    });
  }, 15000);

  it("confirms an owner approval and publishes versioned bundles through the CLI", async () => {
    const root = await mkdtemp(join(tmpdir(), "xvois-cli-smoke-"));
    try {
      const candidates = discoverCapabilities([extractPage(HTML, SITE_URL)], NOW).capabilities;
      const form = candidates.find((item) => item.invocation.kind === "site_action");
      if (!form) throw new Error("fixture form missing");
      const bundleDir = join(root, "bundle");
      const bundle = buildAgentBundle({
        site: { url: SITE_URL, title: "Tours" },
        capabilities: candidates,
        publishable: (capability) => capability.id === "read_site_overview",
        generatedAt: NOW,
      });
      await writeArtifactFiles(bundleDir, buildOawArtifacts(bundle).files);

      const record = await verifyWellKnownDomain({
        siteUrl: SITE_URL,
        token: TOKEN,
        now: NOW,
        fetchText: async () => ({ status: 200, text: `xvois-domain-verification=${TOKEN}` }),
      });
      const recordPath = join(root, "domain.json");
      await writeArtifactFiles(root, { "domain.json": JSON.stringify(record, null, 2) });
      const approvalPath = join(root, "approval.json");

      const approved = await runCli([
        "owner-approve",
        bundleDir,
        form.id,
        "--owner",
        "Ada",
        "--domain-record",
        recordPath,
        "--require-approval",
        "--approval-out",
        approvalPath,
        "--json",
      ]);
      const approvedJson = JSON.parse(approved.stdout) as {
        capability: { id: string; status: string; permissions: Array<{ requiresApproval: boolean }> };
        approval: { owner: string; requiresApproval: boolean };
      };
      expect(approvedJson.capability.id).toBe(form.id);
      expect(approvedJson.capability.status).toBe("owner_confirmed");
      expect(approvedJson.capability.permissions.every((permission) => permission.requiresApproval)).toBe(true);
      expect(approvedJson.approval).toMatchObject({ owner: "Ada", requiresApproval: true });
      expect(JSON.parse(await readFile(approvalPath, "utf8"))).toMatchObject({ capabilityId: form.id });

      const registryDir = join(root, "registry");
      const published = await runCli(["registry", "publish", bundleDir, "--registry", registryDir, "--version", "1.0.0", "--json"]);
      const publishedJson = JSON.parse(published.stdout) as { name: string; version: string; entry: { contentHash: string } };
      expect(publishedJson).toMatchObject({ name: "tours_example", version: "1.0.0" });
      expect(publishedJson.entry.contentHash).toMatch(/^[0-9a-f]{64}$/);

      const bundleV2 = join(root, "bundle-v2");
      const bundleTwo = buildAgentBundle({
        site: { url: SITE_URL, title: "Tours updated" },
        capabilities: candidates,
        publishable: (capability) => capability.id === "read_site_overview",
        generatedAt: NOW,
      });
      await writeArtifactFiles(bundleV2, buildOawArtifacts(bundleTwo).files);
      await runCli(["registry", "publish", bundleV2, "--registry", registryDir, "--version", "1.1.0", "--json"]);

      const listed = await runCli(["registry", "list", "--registry", registryDir, "--json"]);
      const index = JSON.parse(listed.stdout) as { bundles: Record<string, { current: string; versions: unknown[] }> };
      expect(index.bundles.tours_example?.current).toBe("1.1.0");
      expect(index.bundles.tours_example?.versions).toHaveLength(2);

      const rolledBack = await runCli(["registry", "rollback", "tours_example", "1.0.0", "--registry", registryDir, "--json"]);
      expect(JSON.parse(rolledBack.stdout)).toMatchObject({ name: "tours_example", current: "1.0.0" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 40000);
});
