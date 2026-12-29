import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { XvoisError } from "@xvois/shared";
import { restrictFile } from "./signing-keys.js";
import type { ConsentRecord, StoredTask } from "./types.js";

export const LEGACY_STATE_FILE = "control-plane.json";

export interface LegacyState {
  sha256: string;
  data: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Reads the JSON state written before the control plane used SQLite. */
export function readLegacyState(dataDir: string): LegacyState | undefined {
  const file = join(dataDir, LEGACY_STATE_FILE);
  if (!existsSync(file)) return undefined;
  const text = readFileSync(file, "utf8");
  let data: unknown;
  try {
    data = JSON.parse(text) as unknown;
  } catch {
    throw new XvoisError("CONFIG_ERROR", `Control plane state file is not valid JSON: ${file}`);
  }
  if (!isRecord(data)) throw new XvoisError("CONFIG_ERROR", `Control plane state file is invalid: ${file}`);
  return { sha256: createHash("sha256").update(text, "utf8").digest("hex"), data };
}

/** Renames the imported file. It still holds the old signing secret, so access is restricted as well. */
export function backUpLegacyState(dataDir: string): string {
  const file = join(dataDir, LEGACY_STATE_FILE);
  let backup = `${file}.bak`;
  for (let index = 1; existsSync(backup); index += 1) backup = `${file}.${index}.bak`;
  renameSync(file, backup);
  restrictFile(backup);
  return backup;
}

/** `requestedBy` used to hold whatever the caller typed. It becomes the unverified `onBehalfOf`. */
export function moveCallerClaims(tasks: StoredTask[], consents: ConsentRecord[]): void {
  for (const item of [...tasks, ...consents.map((consent) => consent.summary)]) {
    if (item?.requestedBy === undefined) continue;
    item.onBehalfOf = item.requestedBy;
    delete item.requestedBy;
  }
}

/**
 * The old version saved nothing before it called a handler. A task that had an approved consent, or needed none,
 * and still has no result was therefore interrupted, and its next unfinished step may have run.
 */
export function interruptedLegacyStep(task: StoredTask): StoredTask["steps"][number] | undefined {
  const waiting = task.status === "awaiting_consent" && task.pendingConsentId !== undefined;
  if (waiting || (task.status !== "awaiting_consent" && task.status !== "running")) return undefined;
  return task.steps.find((step) => step.status !== "succeeded");
}
