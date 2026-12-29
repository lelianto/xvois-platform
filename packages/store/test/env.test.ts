import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createStoreFromEnv, FirestoreStore, MemoryStore, SqliteStore } from "../src/index.js";

const config = { code: "CONFIG_ERROR" };
const failure = (env: Record<string, string>) => {
  try {
    createStoreFromEnv(env);
  } catch (error) {
    return error;
  }
  return undefined;
};

describe("createStoreFromEnv", () => {
  it("opens the store that was asked for", async () => {
    const dir = mkdtempSync(join(tmpdir(), "xvois-store-env-"));
    const sqlite = createStoreFromEnv({ XVOIS_STORE: "sqlite", XVOIS_SQLITE_PATH: join(dir, "store.sqlite") });
    try {
      expect(sqlite).toBeInstanceOf(SqliteStore);
      expect(createStoreFromEnv({ XVOIS_STORE: "memory" })).toBeInstanceOf(MemoryStore);
      expect(createStoreFromEnv({})).toBeInstanceOf(MemoryStore);
      expect(createStoreFromEnv({ XVOIS_STORE: "firestore", XVOIS_FIRESTORE_DATABASE: "xvois" })).toBeInstanceOf(FirestoreStore);
    } finally {
      await sqlite.close();
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it("refuses stores that lose data on Cloud Run", () => {
    const run = { K_SERVICE: "xvois-web" };
    expect(failure({ ...run })).toMatchObject(config);
    expect(failure({ ...run, XVOIS_STORE: "memory" })).toMatchObject(config);
    expect(failure({ ...run, XVOIS_STORE: "sqlite", XVOIS_SQLITE_PATH: "/tmp/a.sqlite" })).toMatchObject(config);
    expect(failure({ ...run, XVOIS_STORE: "firestore", XVOIS_FIRESTORE_DATABASE: "xvois" })).toBeUndefined();
  });

  it("names the setting that is missing or wrong", () => {
    expect(failure({ XVOIS_STORE: "sqlite" })).toMatchObject({ ...config, message: expect.stringContaining("XVOIS_SQLITE_PATH") });
    expect(failure({ XVOIS_STORE: "firestore" })).toMatchObject({
      ...config,
      message: expect.stringContaining("XVOIS_FIRESTORE_DATABASE"),
    });
    expect(failure({ XVOIS_STORE: "redis" })).toMatchObject({ ...config, message: expect.stringContaining("redis") });
  });
});
