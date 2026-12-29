import type { DatabaseSync } from "node:sqlite";
import { XvoisError, nodeBuiltin } from "@xvois/shared";
import { checkKey, checkList, collectWrites, filterFields, type PendingWrite } from "./rules.js";
import type { ListOptions, Store, StoreDocument, StoreTransaction } from "./types.js";

const MAX_ATTEMPTS = 25;
const SQLITE_BUSY = 5;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS documents (
    collection TEXT NOT NULL,
    id TEXT NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY (collection, id)
  );
  CREATE TABLE IF NOT EXISTS document_fields (
    collection TEXT NOT NULL,
    field TEXT NOT NULL,
    value TEXT NOT NULL,
    id TEXT NOT NULL,
    PRIMARY KEY (collection, field, value, id)
  ) WITHOUT ROWID;
`;

/**
 * Store in one SQLite file, for local runs and single-machine installs. Several instances and processes may share
 * the file: a transaction remembers what it read, and runs again when any of it changed before the commit. The file
 * is locked only during the commit, never while `work` waits.
 */
export class SqliteStore implements Store {
  private readonly db: DatabaseSync;
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;

  constructor(path: string) {
    if (path !== ":memory:") nodeBuiltin("node:fs").mkdirSync(nodeBuiltin("node:path").dirname(path), { recursive: true });
    this.db = new (nodeBuiltin("node:sqlite").DatabaseSync)(path);
    this.db.exec("PRAGMA busy_timeout = 5000");
    // Two processes that create the file at the same moment: SQLite refuses this step at once, without the wait above.
    for (let attempt = 1; ; attempt += 1) {
      try {
        this.db.exec("PRAGMA journal_mode = WAL");
        this.db.exec(SCHEMA);
        break;
      } catch (error) {
        const busy = ((error as { errcode?: number }).errcode ?? 0) % 256 === SQLITE_BUSY;
        if (!busy || attempt >= MAX_ATTEMPTS) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      }
    }
  }

  private read(collection: string, id: string): string | undefined {
    const row = this.db.prepare("SELECT data FROM documents WHERE collection = ? AND id = ?").get(collection, id);
    return row?.data as string | undefined;
  }

  async get<T extends StoreDocument>(collection: string, id: string): Promise<T | undefined> {
    checkKey(collection, id);
    const json = this.read(collection, id);
    return json === undefined ? undefined : (JSON.parse(json) as T);
  }

  async list<T extends StoreDocument>(collection: string, options: ListOptions = {}): Promise<Array<{ id: string; data: T }>> {
    const { where, after, limit } = checkList(collection, options);
    const rows = where
      ? this.db
          .prepare(
            // CROSS JOIN keeps document_fields as the outer loop, so rows arrive in id order and stop at the limit.
            `SELECT d.id, d.data FROM document_fields f CROSS JOIN documents d ON d.collection = f.collection AND d.id = f.id
             WHERE f.collection = ? AND f.field = ? AND f.value = ? AND f.id > ? ORDER BY f.id LIMIT ?`,
          )
          .all(collection, where.field, JSON.stringify(where.value), after, limit)
      : this.db.prepare("SELECT id, data FROM documents WHERE collection = ? AND id > ? ORDER BY id LIMIT ?").all(collection, after, limit);
    return rows.map((row) => ({ id: row.id as string, data: JSON.parse(row.data as string) as T }));
  }

  transaction<T>(work: (tx: StoreTransaction) => Promise<T>): Promise<T> {
    const run = this.queue.then(() => this.runWithRetries(work));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async runWithRetries<T>(work: (tx: StoreTransaction) => Promise<T>): Promise<T> {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const seen = new Map<string, { collection: string; id: string; json: string | undefined }>();
      const read = async (collection: string, id: string) => {
        const key = `${collection}/${id}`;
        const known = seen.get(key) ?? { collection, id, json: this.read(collection, id) };
        seen.set(key, known);
        return known.json;
      };
      const outcome = await collectWrites(read, work).then(
        (value) => ({ ...value, failure: undefined }),
        (error: unknown) => ({ result: undefined as T, writes: [], failure: { error } }),
      );
      // A failure counts only when it came from current data. Reads made at different moments may not fit together.
      if (this.commit([...seen.values()], outcome.writes)) {
        if (outcome.failure) throw outcome.failure.error;
        return outcome.result;
      }
      await new Promise((resolve) => setTimeout(resolve, Math.random() * Math.min(100, 2 ** attempt)));
    }
    throw new XvoisError("STORE_CONFLICT", "The data kept changing. Try again.");
  }

  /** Applies the writes and returns true, or returns false when something that was read has changed. */
  private commit(reads: PendingWrite[], writes: PendingWrite[]): boolean {
    try {
      this.db.exec(writes.length > 0 ? "BEGIN IMMEDIATE" : "BEGIN");
    } catch (error) {
      if ((error as { errcode?: number }).errcode !== SQLITE_BUSY) throw error;
      throw new XvoisError("STORE_CONFLICT", "The database is busy. Try again.");
    }
    try {
      const current = reads.every(({ collection, id, json }) => this.read(collection, id) === json);
      if (current) for (const write of writes) this.apply(write);
      this.db.exec(current ? "COMMIT" : "ROLLBACK");
      return current;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // SQLite already rolled back. The first error is the useful one.
      }
      throw error;
    }
  }

  private apply({ collection, id, json }: PendingWrite): void {
    const previous = this.read(collection, id);
    if (previous !== undefined) {
      const remove = this.db.prepare("DELETE FROM document_fields WHERE collection = ? AND field = ? AND value = ? AND id = ?");
      for (const [field, value] of filterFields(previous)) remove.run(collection, field, JSON.stringify(value), id);
    }
    if (json === undefined) {
      this.db.prepare("DELETE FROM documents WHERE collection = ? AND id = ?").run(collection, id);
      return;
    }
    this.db
      .prepare(
        "INSERT INTO documents (collection, id, data) VALUES (?, ?, ?) ON CONFLICT (collection, id) DO UPDATE SET data = excluded.data",
      )
      .run(collection, id, json);
    const add = this.db.prepare("INSERT INTO document_fields (collection, field, value, id) VALUES (?, ?, ?, ?)");
    for (const [field, value] of filterFields(json)) add.run(collection, field, JSON.stringify(value), id);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.queue;
    this.db.close();
  }
}
