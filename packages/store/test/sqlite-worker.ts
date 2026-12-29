// Started by sqlite.test.ts: adds to one counter from a separate process.
import { SqliteStore } from "../src/index.js";

const [path = "", count = "0"] = process.argv.slice(2);
const store = new SqliteStore(path);
for (let n = 0; n < Number(count); n += 1) {
  await store.transaction(async (tx) => {
    const current = await tx.get<{ n: number }>("counters", "a");
    tx.set("counters", "a", { n: (current?.n ?? 0) + 1 });
  });
}
await store.close();
