import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { validateOawArtifacts, type ArtifactCheck } from "@xvois/protocol-adapters";

export { compileSite, type CompiledSite, type CompileOptions } from "@xvois/onboarding/compile";

/** Checks an output folder previously written by `xvois compile`. */
export async function checkBundleDirectory(directory: string): Promise<ArtifactCheck> {
  const root = resolve(directory);
  const paths = ["agent-manifest.json", "links.json", "capabilities.json", "discovery.json"];
  const files: Record<string, string> = {};
  const issues: string[] = [];

  for (const relative of paths) {
    try {
      files[relative] = await readFile(resolve(root, relative), "utf8");
    } catch {
      issues.push(`Missing file: ${relative}`);
    }
  }

  if (files["agent-manifest.json"]) {
    try {
      const manifest = JSON.parse(files["agent-manifest.json"]) as { hocon?: string };
      if (manifest.hocon) {
        files[manifest.hocon] = await readFile(resolve(root, manifest.hocon), "utf8");
      }
    } catch {
      issues.push("agent-manifest.json is not valid JSON.");
    }
  }

  if (files["discovery.json"]) {
    try {
      JSON.parse(files["discovery.json"]);
    } catch {
      issues.push("discovery.json is not valid JSON.");
    }
  }

  try {
    files["offers.json"] = await readFile(resolve(root, "offers.json"), "utf8");
  } catch {
    // offers.json is optional for bundles written before offers existed.
  }

  const artifactCheck = validateOawArtifacts(files);
  const allIssues = [...issues, ...artifactCheck.issues];
  return { ok: allIssues.length === 0, issues: allIssues };
}
