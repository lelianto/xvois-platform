import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { SqliteStore, type Store } from "../src/index.js";
import { describeStore } from "./suite.js";

const dir = mkdtempSync(join(tmpdir(), "xvois-store-"));
let files = 0;
const newPath = () => join(dir, "nested", `store-${++files}.sqlite`);
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

async function increment(store: Store): Promise<void> {
  await store.transaction(async (tx) => {
    const current = await tx.get<{ n: number }>("counters", "a");
    await new Promise((resolve) => setImmediate(resolve));
    tx.set("counters", "a", { n: (current?.n ?? 0) + 1 });
  });
}

describeStore("SqliteStore on a file", () => new SqliteStore(newPath()));
describeStore("SqliteStore in memory", () => new SqliteStore(":memory:"));

describe("SqliteStore with several users of one file", () => {
  it("loses no update between two instances", async () => {
    const path = newPath();
    const stores = [new SqliteStore(path), new SqliteStore(path)];
    await Promise.all(Array.from({ length: 50 }, (_, n) => increment(stores[n % 2] as Store)));
    expect(await stores[0]?.get("counters", "a")).toEqual({ n: 50 });
    await Promise.all(stores.map((store) => store.close()));
  });

  it("loses no update between two processes", { timeout: 60_000 }, async () => {
    const path = newPath();
    const worker = fileURLToPath(new URL("./sqlite-worker.ts", import.meta.url));
    const run = () => promisify(execFile)(process.execPath, ["--import", "tsx", worker, path, "40"]);
    await Promise.all([run(), run(), run(), run()]);
    const store = new SqliteStore(path);
    expect(await store.get("counters", "a")).toEqual({ n: 160 });
    await store.close();
  });

  it("runs the work again when another instance changed what it read", async () => {
    const path = newPath();
    const [store, other] = [new SqliteStore(path), new SqliteStore(path)];
    await store.transaction(async (tx) => tx.set("stock", "a", { left: 1 }));
    let attempts = 0;
    const work = store.transaction(async (tx) => {
      attempts += 1;
      const stock = await tx.get<{ left: number }>("stock", "a");
      if (attempts === 1) await other.transaction(async (inner) => inner.set("stock", "a", { left: 0 }));
      if (stock?.left === 0) throw new Error("sold out");
      tx.set("stock", "a", { left: 0, soldTo: "second" });
    });
    await expect(work).rejects.toThrow("sold out");
    expect(attempts).toBe(2);
    expect(await store.get("stock", "a")).toEqual({ left: 0 });
    await Promise.all([store.close(), other.close()]);
  });

  it("gives up with STORE_CONFLICT instead of overwriting", async () => {
    const path = newPath();
    const [store, other] = [new SqliteStore(path), new SqliteStore(path)];
    let n = 0;
    const work = store.transaction(async (tx) => {
      await tx.get("stock", "a");
      n += 1;
      await other.transaction(async (inner) => inner.set("stock", "a", { n }));
      tx.set("stock", "a", { n: -1 });
    });
    await expect(work).rejects.toMatchObject({ code: "STORE_CONFLICT" });
    expect(await store.get("stock", "a")).toEqual({ n });
    await Promise.all([store.close(), other.close()]);
  });

  it("keeps data after it is closed and opened again", async () => {
    const path = newPath();
    const first = new SqliteStore(path);
    await increment(first);
    await first.close();
    await first.close();
    const second = new SqliteStore(path);
    expect(await second.get("counters", "a")).toEqual({ n: 1 });
    await second.close();
  });
});

describe("SqliteStore list", () => {
  it("reads only the rows it returns", async () => {
    const path = newPath();
    const store = new SqliteStore(path);
    await store.transaction(async (tx) => {
      for (const id of ["a", "b", "c", "d"]) tx.set("orders", id, { seller: id === "b" ? "y" : "x" });
    });
    const raw = new DatabaseSync(path);
    raw.exec("UPDATE documents SET data = 'unreadable' WHERE id IN ('b', 'd')");
    raw.close();
    const where = { field: "seller", value: "x" };
    expect((await store.list("orders", { where, limit: 2 })).map((item) => item.id)).toEqual(["a", "c"]);
    expect((await store.list("orders", { limit: 1 })).map((item) => item.id)).toEqual(["a"]);
    await expect(store.list("orders")).rejects.toThrow();
    await store.close();
  });
});
