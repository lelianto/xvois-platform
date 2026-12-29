import { XvoisError } from "@xvois/shared";
import { FirestoreStore } from "./firestore.js";
import { MemoryStore } from "./memory.js";
import { SqliteStore } from "./sqlite.js";
import type { Store } from "./types.js";

/**
 * Opens the store named by `XVOIS_STORE`: `memory` (the default), `sqlite` with `XVOIS_SQLITE_PATH`, or `firestore`
 * with `XVOIS_FIRESTORE_DATABASE`. On Cloud Run only `firestore` is accepted, because its disks and memory do not last.
 */
export function createStoreFromEnv(env: Record<string, string | undefined> = process.env): Store {
  const kind = env.XVOIS_STORE?.trim() || "memory";
  const required = (name: string): string => {
    const value = env[name]?.trim();
    if (!value) throw new XvoisError("CONFIG_ERROR", `XVOIS_STORE=${kind} needs ${name}.`);
    return value;
  };
  if (kind !== "memory" && kind !== "sqlite" && kind !== "firestore") {
    throw new XvoisError("CONFIG_ERROR", `Unknown XVOIS_STORE "${kind}". Use memory, sqlite, or firestore.`);
  }
  if (kind !== "firestore" && env.K_SERVICE) {
    throw new XvoisError("CONFIG_ERROR", `The ${kind} store loses its data on Cloud Run. Set XVOIS_STORE=firestore.`);
  }
  if (kind === "firestore") return new FirestoreStore({ databaseId: required("XVOIS_FIRESTORE_DATABASE") });
  return kind === "sqlite" ? new SqliteStore(required("XVOIS_SQLITE_PATH")) : new MemoryStore();
}
