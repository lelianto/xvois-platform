import { checkKey, checkList, collectWrites, filterFields, type Scalar } from "./rules.js";
import type { ListOptions, Store, StoreDocument, StoreTransaction } from "./types.js";

interface Entry {
  json: string;
  fields: Map<string, Scalar>;
}

/** In-process store for tests and local runs. Transactions run one at a time. */
export class MemoryStore implements Store {
  private readonly collections = new Map<string, Map<string, Entry>>();
  private queue: Promise<unknown> = Promise.resolve();

  async get<T extends StoreDocument>(collection: string, id: string): Promise<T | undefined> {
    checkKey(collection, id);
    const found = this.collections.get(collection)?.get(id);
    return found && (JSON.parse(found.json) as T);
  }

  async list<T extends StoreDocument>(collection: string, options: ListOptions = {}): Promise<Array<{ id: string; data: T }>> {
    const { where, after, limit } = checkList(collection, options);
    return [...(this.collections.get(collection) ?? [])]
      .filter(([id, entry]) => id > after && (!where || entry.fields.get(where.field) === where.value))
      .sort(([left], [right]) => (left < right ? -1 : 1))
      .slice(0, limit)
      .map(([id, entry]) => ({ id, data: JSON.parse(entry.json) as T }));
  }

  transaction<T>(work: (tx: StoreTransaction) => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const read = async (collection: string, id: string) => this.collections.get(collection)?.get(id)?.json;
      const { result, writes } = await collectWrites(read, work);
      for (const { collection, id, json } of writes) {
        const target = this.collections.get(collection) ?? new Map<string, Entry>();
        this.collections.set(collection, target);
        if (json === undefined) target.delete(id);
        else target.set(id, { json, fields: new Map(filterFields(json)) });
      }
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async close(): Promise<void> {}
}
