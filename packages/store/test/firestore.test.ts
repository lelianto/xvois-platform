import { describe, expect, it, vi } from "vitest";
import { FirestoreStore, type Store } from "../src/index.js";
import { describeStore } from "./suite.js";

// The "demo-" prefix marks a project that does not exist, so nothing here can reach a real database.
const open = () => new FirestoreStore({ projectId: "demo-xvois-store", databaseId: "(default)" });
const skip = !process.env.FIRESTORE_EMULATOR_HOST;

describeStore("FirestoreStore on the emulator", open, { skip });

describe.skipIf(skip)("FirestoreStore with several instances", () => {
  it("loses no update between two instances", { timeout: 60_000 }, async () => {
    const stores = [open(), open()];
    const id = `shared-${Date.now()}`;
    await Promise.all(
      Array.from({ length: 50 }, (_, n) =>
        (stores[n % 2] as Store).transaction(async (tx) => {
          const current = await tx.get<{ n: number }>("counters", id);
          tx.set("counters", id, { n: (current?.n ?? 0) + 1 });
        }),
      ),
    );
    expect(await stores[0]?.get("counters", id)).toEqual({ n: 50 });
    await Promise.all(stores.map((store) => store.close()));
  });
});

describe("FirestoreStore without a connection", () => {
  it("opens and closes without loading the client", async () => {
    await expect(open().close()).resolves.toBeUndefined();
  });

  it("finds the client when a bundler puts the CommonJS module under default", async () => {
    const get = async () => ({ get: () => '{"n":1}' });
    class Firestore {
      collection = () => ({ doc: () => ({ get }) });
      terminate = async () => undefined;
    }
    vi.doMock("@google-cloud/firestore", () => ({ default: { Firestore }, Firestore: undefined }));
    try {
      const store = open();
      expect(await store.get("orders", "a")).toEqual({ n: 1 });
      await store.close();
    } finally {
      vi.doUnmock("@google-cloud/firestore");
    }
  });
});
