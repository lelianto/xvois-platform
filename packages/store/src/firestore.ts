import type { Firestore } from "@google-cloud/firestore";
import { XvoisError } from "@xvois/shared";
import { checkKey, checkList, collectWrites, filterFields } from "./rules.js";
import type { ListOptions, Store, StoreDocument, StoreTransaction } from "./types.js";

const MAX_ATTEMPTS = 25;
const GRPC_ABORTED = 10;

export interface FirestoreStoreOptions {
  /** Defaults to the project of the running service. */
  projectId?: string;
  databaseId: string;
}

/**
 * Store for Cloud Run. The client library loads on first use. A Firestore document holds `json`, the exact document,
 * because Firestore itself cannot keep nested lists or every key, and `fields`, the top-level values `list` filters on.
 *
 * One instance runs its transactions one at a time. Firestore locks what a transaction reads, so 50 at once on one
 * document wait for each other's locks for more than a minute. Races between instances are left to those locks.
 */
export class FirestoreStore implements Store {
  private client: Promise<{ db: Firestore; module: typeof import("@google-cloud/firestore") }> | undefined;

  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: FirestoreStoreOptions) {}

  private connect() {
    this.client ??= import("@google-cloud/firestore").then((loaded) => {
      // The library is CommonJS. Next.js puts its exports under `default` only.
      const module = loaded.Firestore ? loaded : (loaded as unknown as { default: typeof loaded }).default;
      return { db: new module.Firestore({ ...this.options }), module };
    });
    return this.client;
  }

  async get<T extends StoreDocument>(collection: string, id: string): Promise<T | undefined> {
    checkKey(collection, id);
    const { db } = await this.connect();
    const json = (await db.collection(collection).doc(id).get()).get("json") as string | undefined;
    return json === undefined ? undefined : (JSON.parse(json) as T);
  }

  async list<T extends StoreDocument>(collection: string, options: ListOptions = {}): Promise<Array<{ id: string; data: T }>> {
    const { where, after, limit } = checkList(collection, options);
    const { db, module } = await this.connect();
    let query = db.collection(collection).orderBy(module.FieldPath.documentId()).select("json").limit(limit);
    if (where) query = query.where(new module.FieldPath("fields", where.field), "==", where.value);
    if (after !== "") query = query.startAfter(after);
    const { docs } = await query.get();
    return docs.map((doc) => ({ id: doc.id, data: JSON.parse(doc.get("json") as string) as T }));
  }

  transaction<T>(work: (tx: StoreTransaction) => Promise<T>): Promise<T> {
    const run = this.queue.then(() => this.runWithRetries(work));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async runWithRetries<T>(work: (tx: StoreTransaction) => Promise<T>): Promise<T> {
    const { db } = await this.connect();
    try {
      return await db.runTransaction(
        async (tx) => {
          const read = async (collection: string, id: string) =>
            (await tx.get(db.collection(collection).doc(id))).get("json") as string | undefined;
          const { result, writes } = await collectWrites(read, work);
          for (const { collection, id, json } of writes) {
            const ref = db.collection(collection).doc(id);
            if (json === undefined) tx.delete(ref);
            else tx.set(ref, { json, fields: Object.fromEntries(filterFields(json)) });
          }
          return result;
        },
        { maxAttempts: MAX_ATTEMPTS },
      );
    } catch (error) {
      if ((error as { code?: unknown }).code !== GRPC_ABORTED) throw error;
      throw new XvoisError("STORE_CONFLICT", "The data kept changing. Try again.");
    }
  }

  async close(): Promise<void> {
    await this.queue;
    const client = this.client;
    this.client = undefined;
    if (client) await (await client).db.terminate();
  }
}
