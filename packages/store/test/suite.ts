import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Store } from "../src/index.js";

let run = 0;

/** The behaviour every `Store` must have. Each test uses its own collection, so stores are never wiped. */
export function describeStore(name: string, open: () => Store | Promise<Store>, options: { skip?: boolean } = {}): void {
  describe.skipIf(options.skip)(name, () => {
    let store: Store;
    let collection = "";
    const fresh = () => {
      run += 1;
      collection = `t${run}_${Date.now().toString(36)}`;
      return collection;
    };
    const put = (docs: Record<string, Record<string, unknown>>) =>
      store.transaction(async (tx) => {
        for (const [id, data] of Object.entries(docs)) tx.set(collection, id, data);
      });
    const ids = async (listOptions?: Parameters<Store["list"]>[1]) => (await store.list(collection, listOptions)).map((item) => item.id);

    beforeAll(async () => {
      store = await open();
    });
    afterAll(() => store.close());

    it("counts 50 concurrent increments as 50", { timeout: 60_000 }, async () => {
      fresh();
      await Promise.all(
        Array.from({ length: 50 }, () =>
          store.transaction(async (tx) => {
            const current = await tx.get<{ n: number }>(collection, "a");
            tx.set(collection, "a", { n: (current?.n ?? 0) + 1 });
          }),
        ),
      );
      expect(await store.get(collection, "a")).toEqual({ n: 50 });
    });

    it("lets one of several concurrent creators win", async () => {
      fresh();
      const created = await Promise.all(
        Array.from({ length: 8 }, (_, n) =>
          store.transaction(async (tx) => {
            if (await tx.get(collection, "once")) return false;
            tx.set(collection, "once", { n });
            return true;
          }),
        ),
      );
      expect(created.filter(Boolean)).toHaveLength(1);
    });

    it("leaves nothing behind when the work fails, and keeps working", async () => {
      fresh();
      await put({ kept: { state: "before" } });
      const failing = store.transaction(async (tx) => {
        await tx.get(collection, "kept");
        tx.set(collection, "kept", { state: "after" });
        tx.set(collection, "new", { state: "quoted" });
        throw new Error("boom");
      });
      await expect(failing).rejects.toThrow("boom");
      expect(await store.get(collection, "kept")).toEqual({ state: "before" });
      expect(await store.get(collection, "new")).toBeUndefined();
      expect(await ids({ where: { field: "state", value: "quoted" } })).toEqual([]);
      expect(await store.transaction(async () => "next")).toBe("next");
    });

    it("refuses reads after writes and writes nothing", async () => {
      fresh();
      const late = store.transaction(async (tx) => {
        tx.set(collection, "a", { n: 1 });
        await tx.get(collection, "a");
      });
      await expect(late).rejects.toThrow("reads must come before writes");
      expect(await store.get(collection, "a")).toBeUndefined();
    });

    it("refuses to use a transaction after it ended", async () => {
      fresh();
      let leaked: Parameters<Parameters<Store["transaction"]>[0]>[0] | undefined;
      await store.transaction(async (tx) => {
        leaked = tx;
      });
      expect(() => leaked?.set(collection, "a", {})).toThrow("has ended");
      await expect(leaked?.get(collection, "a")).rejects.toThrow("has ended");
    });

    it("filters on equality with the exact type", async () => {
      fresh();
      await put({ a: { v: 1 }, b: { v: "1" }, c: { v: true }, d: { v: null }, e: {}, f: { v: { v: 1 } }, g: { v: 1.5 }, h: { v: "true" } });
      expect(await ids({ where: { field: "v", value: 1 } })).toEqual(["a"]);
      expect(await ids({ where: { field: "v", value: "1" } })).toEqual(["b"]);
      expect(await ids({ where: { field: "v", value: true } })).toEqual(["c"]);
      expect(await ids({ where: { field: "v", value: 1.5 } })).toEqual(["g"]);
      expect(await ids({ where: { field: "missing", value: "1" } })).toEqual([]);
    });

    it("moves a document between filters when it changes", async () => {
      fresh();
      await put({ a: { state: "open", n: 1 }, b: { state: "open" } });
      await put({ a: { state: "done" } });
      expect(await ids({ where: { field: "state", value: "open" } })).toEqual(["b"]);
      expect(await ids({ where: { field: "state", value: "done" } })).toEqual(["a"]);
      expect(await ids({ where: { field: "n", value: 1 } })).toEqual([]);
    });

    it("orders by id and pages without gaps", async () => {
      fresh();
      await put(Object.fromEntries(["c", "a", "B", "b", "a-1", "10", "9"].map((id) => [id, { seller: id === "b" ? "y" : "x" }])));
      expect(await ids()).toEqual(["10", "9", "B", "a", "a-1", "b", "c"]);
      expect(await ids({ after: "" })).toHaveLength(7);
      expect(await ids({ after: "aa" })).toEqual(["b", "c"]);
      const where = { field: "seller", value: "x" };
      const seen: string[] = [];
      for (let after: string | undefined; ; after = seen.at(-1)) {
        const page = await ids({ where, limit: 2, ...(after === undefined ? {} : { after }) });
        if (page.length === 0) break;
        seen.push(...page);
      }
      expect(seen).toEqual(["10", "9", "B", "a", "a-1", "c"]);
    });

    it("returns 50 by default and between 1 and 500 on request", async () => {
      fresh();
      await put(Object.fromEntries(Array.from({ length: 501 }, (_, n) => [String(n).padStart(3, "0"), { n }])));
      expect(await ids()).toHaveLength(50);
      expect(await ids({ limit: 0 })).toEqual(["000"]);
      expect(await ids({ limit: 2.9 })).toEqual(["000", "001"]);
      expect(await ids({ limit: 9_999 })).toHaveLength(500);
      expect(await ids({ limit: Number.NaN })).toHaveLength(50);
    });

    it("returns and keeps copies", async () => {
      fresh();
      const original = { items: ["one"] };
      await store.transaction(async (tx) => {
        tx.set(collection, "a", original);
        original.items.push("two");
      });
      const first = await store.get<{ items: string[] }>(collection, "a");
      first?.items.push("three");
      const [listed] = await store.list<{ items: string[] }>(collection);
      listed?.data.items.push("four");
      expect(await store.get(collection, "a")).toEqual({ items: ["one"] });
    });

    it("keeps any JSON value, including nested lists and awkward keys", async () => {
      fresh();
      const data = { list: [[1, [2]], []], none: null, text: "é 漢 😀 '\"", "a.b/c": { "": 0 }, big: 9_007_199_254_740_991, f: 0.1 };
      await put({ a: data });
      expect(await store.get(collection, "a")).toEqual(data);
      await put({ a: { gone: undefined, kept: 1 } });
      expect(Object.keys((await store.get(collection, "a")) ?? {})).toEqual(["kept"]);
    });

    it("deletes documents and their filter entries", async () => {
      fresh();
      await put({ a: { state: "open" }, b: { state: "open" } });
      await store.transaction(async (tx) => {
        tx.delete(collection, "a");
        tx.delete(collection, "never-existed");
      });
      expect(await store.get(collection, "a")).toBeUndefined();
      expect(await ids({ where: { field: "state", value: "open" } })).toEqual(["b"]);
    });

    it("applies the last write when one transaction writes an id twice", async () => {
      fresh();
      await store.transaction(async (tx) => {
        tx.set(collection, "a", { n: 1, old: "x" });
        tx.set(collection, "a", { n: 2 });
        tx.set(collection, "b", { n: 1 });
        tx.delete(collection, "b");
      });
      expect(await store.get(collection, "a")).toEqual({ n: 2 });
      expect(await store.get(collection, "b")).toBeUndefined();
      expect(await ids({ where: { field: "old", value: "x" } })).toEqual([]);
    });

    it("refuses names, documents, and filters that one of the stores cannot hold", async () => {
      fresh();
      const invalid = { code: "INVALID_ARGUMENTS" };
      for (const id of ["", ".", "..", "a/b", "__x__", "é", "a\nb", "x".repeat(1_001)]) {
        await expect(store.get(collection, id), id).rejects.toMatchObject(invalid);
        await expect(put({ [id]: {} }), id).rejects.toMatchObject(invalid);
      }
      await expect(store.get("a/b", "x")).rejects.toMatchObject(invalid);
      await expect(store.list("")).rejects.toMatchObject(invalid);
      for (const field of ["", "a.b", "a b", '"', "__x__"]) {
        await expect(store.list(collection, { where: { field, value: 1 } }), field).rejects.toMatchObject(invalid);
      }
      for (const value of ["x".repeat(1_501), Number.NaN, null, {}]) {
        await expect(store.list(collection, { where: { field: "a", value: value as string } })).rejects.toMatchObject(invalid);
      }
      const documents: unknown[] = [null, [], "text", { text: "x".repeat(900_000) }, { n: 1n }];
      for (const data of documents) {
        await expect(put({ a: data as Record<string, unknown> })).rejects.toMatchObject(invalid);
      }
      expect(await store.list(collection)).toEqual([]);
    });
  });
}
