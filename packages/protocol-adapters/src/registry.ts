import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { XvoisError } from "@xvois/shared";
import { validateOawArtifacts } from "./oaw.js";

export const REGISTRY_SCHEMA_VERSION = "1";
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

export interface RegistryVersionEntry {
  version: string;
  contentHash: string;
  publishedAt: string;
  files: string[];
  published: number;
  heldBack: number;
}

export interface RegistryBundleIndex {
  name: string;
  current: string;
  versions: RegistryVersionEntry[];
}

export interface RegistryIndex {
  schemaVersion: string;
  bundles: Record<string, RegistryBundleIndex>;
}

export interface PublishBundleOptions {
  registryDir: string;
  bundleDir: string;
  version?: string;
  now?: string;
}

export interface PublishBundleResult {
  name: string;
  version: string;
  entry: RegistryVersionEntry;
  current: string;
}

export interface LoadRegistryVersionOptions {
  registryDir: string;
  name: string;
  version?: string;
}

export interface LoadedRegistryVersion {
  name: string;
  version: string;
  entry: RegistryVersionEntry;
  files: Record<string, string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function indexPath(registryDir: string): string {
  return join(resolve(registryDir), "index.json");
}

function snapshotDirectory(registryDir: string, name: string, version: string): string {
  return join(resolve(registryDir), "bundles", name, version);
}

function safeRelativeKey(key: string): boolean {
  return key !== "" && !key.startsWith("/") && !key.startsWith("\\") && !key.includes("../") && key !== ".." && !key.includes("..\\");
}

async function readBundleFiles(root: string): Promise<Record<string, string>> {
  const resolvedRoot = resolve(root);
  const files: Record<string, string> = {};
  let entries: Array<{ isFile(): boolean; name: string; parentPath: string }>;
  try {
    entries = await readdir(resolvedRoot, { withFileTypes: true, recursive: true });
  } catch {
    throw new XvoisError("REGISTRY_INVALID", `Bundle directory is missing or unreadable: ${root}`);
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const fullPath = resolve(entry.parentPath, entry.name);
    const key = relative(resolvedRoot, fullPath).split(sep).join("/");
    if (!safeRelativeKey(key)) continue;
    files[key] = await readFile(fullPath, "utf8");
  }
  return files;
}

function contentHash(files: Record<string, string>): string {
  const hash = createHash("sha256");
  for (const key of Object.keys(files).sort()) {
    hash.update(key, "utf8");
    hash.update("\0");
    hash.update(files[key] ?? "", "utf8");
    hash.update("\0");
  }
  return hash.digest("hex");
}

function parseJsonFile(files: Record<string, string>, path: string): unknown {
  const raw = files[path];
  if (raw === undefined) throw new XvoisError("REGISTRY_INVALID", `Bundle is missing ${path}.`);
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new XvoisError("REGISTRY_INVALID", `${path} is not valid JSON.`);
  }
}

function parseStoredIndex(input: unknown): RegistryIndex {
  if (!isRecord(input) || input.schemaVersion !== REGISTRY_SCHEMA_VERSION || !isRecord(input.bundles)) {
    throw new XvoisError("REGISTRY_INVALID", "Registry index.json has an unsupported structure.");
  }
  return input as unknown as RegistryIndex;
}

async function readIndex(registryDir: string): Promise<RegistryIndex> {
  let raw: string;
  try {
    raw = await readFile(indexPath(registryDir), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { schemaVersion: REGISTRY_SCHEMA_VERSION, bundles: {} };
    }
    throw new XvoisError("REGISTRY_INVALID", `Cannot read registry index: ${error instanceof Error ? error.message : "unknown error"}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new XvoisError("REGISTRY_INVALID", "Registry index.json is not valid JSON.");
  }
  return parseStoredIndex(parsed);
}

async function writeTextAtomic(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporaryPath = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(temporaryPath, content, "utf8");
    await rename(temporaryPath, path);
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function writeSnapshot(directory: string, files: Record<string, string>): Promise<void> {
  const temporaryDirectory = `${directory}.tmp-${process.pid}-${Date.now()}`;
  try {
    for (const [key, content] of Object.entries(files)) {
      if (!safeRelativeKey(key)) throw new XvoisError("REGISTRY_INVALID", `Unsafe bundle file path: ${key}`);
      const target = resolve(temporaryDirectory, key);
      if (!target.startsWith(`${resolve(temporaryDirectory)}${sep}`)) {
        throw new XvoisError("REGISTRY_INVALID", `Unsafe bundle file path: ${key}`);
      }
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content, "utf8");
    }
    await mkdir(dirname(directory), { recursive: true });
    try {
      await rename(temporaryDirectory, directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST" || (error as NodeJS.ErrnoException).code === "EPERM") {
        const existing = await readBundleFiles(directory).catch(() => undefined);
        if (existing) throw new XvoisError("REGISTRY_VERSION_CONFLICT", "Registry version directory already exists.");
      }
      throw error;
    }
  } catch (error) {
    await rm(temporaryDirectory, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

async function readSnapshot(directory: string): Promise<Record<string, string>> {
  try {
    return await readBundleFiles(directory);
  } catch {
    throw new XvoisError("REGISTRY_NOT_FOUND", `Registry snapshot not found: ${directory}`);
  }
}

/** Publishes a validated bundle directory as an immutable registry version. */
export async function publishBundleToRegistry(options: PublishBundleOptions): Promise<PublishBundleResult> {
  const files = await readBundleFiles(options.bundleDir);
  const artifactCheck = validateOawArtifacts(files);
  if (!artifactCheck.ok) {
    throw new XvoisError("REGISTRY_INVALID", `Bundle artifacts are invalid: ${artifactCheck.issues.join(" ")}`);
  }
  const manifest = parseJsonFile(files, "agent-manifest.json");
  if (!isRecord(manifest) || typeof manifest.name !== "string" || !/^[a-z][a-z0-9_]*$/.test(manifest.name)) {
    throw new XvoisError("REGISTRY_INVALID", "Bundle manifest name is missing or invalid.");
  }
  const name = manifest.name;
  const manifestXvois = isRecord(manifest.xvois) ? manifest.xvois : {};
  const version = options.version ?? (typeof manifestXvois.bundleVersion === "string" ? manifestXvois.bundleVersion : undefined);
  if (!version || !SEMVER_PATTERN.test(version)) {
    throw new XvoisError("REGISTRY_INVALID", `Registry version must be semver: ${version ?? "(missing)"}`);
  }
  const snapshot = parseJsonFile(files, "capabilities.json");
  if (!isRecord(snapshot) || !Array.isArray(snapshot.published) || !Array.isArray(snapshot.heldBack)) {
    throw new XvoisError("REGISTRY_INVALID", "capabilities.json must have published and heldBack arrays.");
  }

  const hash = contentHash(files);
  const index = await readIndex(options.registryDir);
  const existingBundle = index.bundles[name] ?? { name, current: version, versions: [] };
  const existingEntry = existingBundle.versions.find((entry) => entry.version === version);
  if (existingEntry) {
    if (existingEntry.contentHash !== hash) {
      throw new XvoisError("REGISTRY_VERSION_CONFLICT", `Version ${version} of ${name} already exists with different content.`);
    }
    return { name, version, entry: existingEntry, current: existingBundle.current };
  }

  const directory = snapshotDirectory(options.registryDir, name, version);
  await writeSnapshot(directory, files);
  const entry: RegistryVersionEntry = {
    version,
    contentHash: hash,
    publishedAt: options.now ?? new Date().toISOString(),
    files: Object.keys(files).sort(),
    published: snapshot.published.length,
    heldBack: snapshot.heldBack.length,
  };
  existingBundle.versions.push(entry);
  existingBundle.current = version;
  index.bundles[name] = existingBundle;
  await writeTextAtomic(indexPath(options.registryDir), JSON.stringify(index, null, 2));
  return { name, version, entry, current: existingBundle.current };
}

export async function listRegistryBundles(registryDir: string): Promise<RegistryIndex> {
  return readIndex(registryDir);
}

/** Moves the current pointer back to a previously published version without deleting newer ones. */
export async function rollbackRegistryBundle(options: {
  registryDir: string;
  name: string;
  version: string;
}): Promise<RegistryBundleIndex> {
  const index = await readIndex(options.registryDir);
  const bundle = index.bundles[options.name];
  if (!bundle) throw new XvoisError("REGISTRY_NOT_FOUND", `Registry bundle not found: ${options.name}`);
  if (!bundle.versions.some((entry) => entry.version === options.version)) {
    throw new XvoisError("REGISTRY_NOT_FOUND", `Registry version not found: ${options.name}@${options.version}`);
  }
  bundle.current = options.version;
  await writeTextAtomic(indexPath(options.registryDir), JSON.stringify(index, null, 2));
  return bundle;
}

/** Loads the current or requested version snapshot and verifies its content hash. */
export async function loadRegistryBundleVersion(options: LoadRegistryVersionOptions): Promise<LoadedRegistryVersion> {
  const index = await readIndex(options.registryDir);
  const bundle = index.bundles[options.name];
  if (!bundle) throw new XvoisError("REGISTRY_NOT_FOUND", `Registry bundle not found: ${options.name}`);
  const version = options.version ?? bundle.current;
  const entry = bundle.versions.find((item) => item.version === version);
  if (!entry) throw new XvoisError("REGISTRY_NOT_FOUND", `Registry version not found: ${options.name}@${version}`);
  const files = await readSnapshot(snapshotDirectory(options.registryDir, options.name, version));
  if (contentHash(files) !== entry.contentHash) {
    throw new XvoisError("REGISTRY_INVALID", `Registry snapshot ${options.name}@${version} failed its content hash check.`);
  }
  return { name: options.name, version, entry, files };
}
