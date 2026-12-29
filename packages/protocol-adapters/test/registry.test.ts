import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildAgentBundle, discoverCapabilities, extractPage, type CapabilityDefinition } from "@xvois/compiler";
import {
  buildOawArtifacts,
  listRegistryBundles,
  loadRegistryBundleVersion,
  publishBundleToRegistry,
  rollbackRegistryBundle,
} from "../src/index.js";

const NOW = "2026-01-01T00:00:00.000Z";
const HTML = `<html><head><title>Tours</title></head><body><h1>Tours</h1><p>Daily tours at 10:00.</p></body></html>`;

function makeBundle(siteTitle: string, capabilities: CapabilityDefinition[]) {
  return buildAgentBundle({
    site: { url: "https://tours.example/", title: siteTitle },
    capabilities,
    publishable: (capability) => capability.id === "read_site_overview",
    generatedAt: NOW,
  });
}

async function writeBundle(dir: string, siteTitle: string) {
  const candidates = discoverCapabilities([extractPage(HTML, "https://tours.example/")], NOW).capabilities;
  const files = buildOawArtifacts(makeBundle(siteTitle, candidates)).files;
  for (const [relative, content] of Object.entries(files)) {
    const target = join(dir, relative);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
}

async function tempDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

describe("versioned bundle registry", () => {
  it("publishes immutable version snapshots and moves the current pointer", async () => {
    const root = await tempDir("xvois-registry-");
    const registryDir = join(root, "registry");
    const bundleV1 = join(root, "bundle-v1");
    const bundleV2 = join(root, "bundle-v2");
    try {
      await writeBundle(bundleV1, "Tours v1");
      await writeBundle(bundleV2, "Tours v2");

      const first = await publishBundleToRegistry({ registryDir, bundleDir: bundleV1, version: "1.0.0", now: NOW });
      expect(first.name).toBe("tours_example");
      expect(first.version).toBe("1.0.0");
      expect(first.entry.contentHash).toMatch(/^[0-9a-f]{64}$/);
      expect(first.entry.published).toBe(1);
      expect(first.entry.heldBack).toBe(0);
      const snapshotManifest = await readFile(join(registryDir, "bundles", "tours_example", "1.0.0", "agent-manifest.json"), "utf8");
      expect(snapshotManifest).toContain("Tours v1");

      const second = await publishBundleToRegistry({ registryDir, bundleDir: bundleV2, version: "1.1.0", now: "2026-01-02T00:00:00.000Z" });
      expect(second.version).toBe("1.1.0");
      expect(second.entry.contentHash).not.toBe(first.entry.contentHash);

      const index = await listRegistryBundles(registryDir);
      expect(index.schemaVersion).toBe("1");
      expect(index.bundles.tours_example?.current).toBe("1.1.0");
      expect(index.bundles.tours_example?.versions.map((entry) => entry.version)).toEqual(["1.0.0", "1.1.0"]);

      const loadedLatest = await loadRegistryBundleVersion({ registryDir, name: "tours_example" });
      expect(loadedLatest.version).toBe("1.1.0");
      expect(loadedLatest.files["agent-manifest.json"]).toContain("Tours v2");

      const loadedOld = await loadRegistryBundleVersion({ registryDir, name: "tours_example", version: "1.0.0" });
      expect(loadedOld.files["agent-manifest.json"]).toContain("Tours v1");

      const rolled = await rollbackRegistryBundle({ registryDir, name: "tours_example", version: "1.0.0" });
      expect(rolled.current).toBe("1.0.0");
      const afterRollback = await loadRegistryBundleVersion({ registryDir, name: "tours_example" });
      expect(afterRollback.files["agent-manifest.json"]).toContain("Tours v1");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("is idempotent for identical republishes and rejects conflicting version reuse", async () => {
    const root = await tempDir("xvois-registry-conflict-");
    const registryDir = join(root, "registry");
    const bundleV1 = join(root, "bundle-v1");
    const bundleChanged = join(root, "bundle-changed");
    try {
      await writeBundle(bundleV1, "Tours v1");
      await writeBundle(bundleChanged, "Tours changed");
      const first = await publishBundleToRegistry({ registryDir, bundleDir: bundleV1, version: "1.0.0", now: NOW });
      const repeat = await publishBundleToRegistry({ registryDir, bundleDir: bundleV1, version: "1.0.0", now: NOW });
      expect(repeat.entry).toEqual(first.entry);
      const indexAfterRepeat = await listRegistryBundles(registryDir);
      expect(indexAfterRepeat.bundles.tours_example?.versions).toHaveLength(1);

      await expect(publishBundleToRegistry({ registryDir, bundleDir: bundleChanged, version: "1.0.0", now: NOW })).rejects.toMatchObject({
        code: "REGISTRY_VERSION_CONFLICT",
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects invalid bundles, invalid versions, and tampered snapshots", async () => {
    const root = await tempDir("xvois-registry-invalid-");
    const registryDir = join(root, "registry");
    const bundleV1 = join(root, "bundle-v1");
    const emptyDir = join(root, "empty");
    try {
      await writeBundle(bundleV1, "Tours v1");
      await mkdir(emptyDir, { recursive: true });
      await expect(publishBundleToRegistry({ registryDir, bundleDir: emptyDir, version: "1.0.0", now: NOW })).rejects.toMatchObject({
        code: "REGISTRY_INVALID",
      });
      await expect(publishBundleToRegistry({ registryDir, bundleDir: bundleV1, version: "v1", now: NOW })).rejects.toMatchObject({
        code: "REGISTRY_INVALID",
      });

      await publishBundleToRegistry({ registryDir, bundleDir: bundleV1, version: "1.0.0", now: NOW });
      const snapshotPath = join(registryDir, "bundles", "tours_example", "1.0.0", "links.json");
      await writeFile(snapshotPath, '{"version":1,"networks":{"tampered":{}}}', "utf8");
      await expect(loadRegistryBundleVersion({ registryDir, name: "tours_example", version: "1.0.0" })).rejects.toMatchObject({
        code: "REGISTRY_INVALID",
      });
      await expect(loadRegistryBundleVersion({ registryDir, name: "missing", version: "1.0.0" })).rejects.toMatchObject({
        code: "REGISTRY_NOT_FOUND",
      });
      await expect(rollbackRegistryBundle({ registryDir, name: "tours_example", version: "9.9.9" })).rejects.toMatchObject({
        code: "REGISTRY_NOT_FOUND",
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
