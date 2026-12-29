import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { XvoisError } from "@xvois/shared";
import { restrictFile } from "./signing-keys.js";

export const STATE_DB_FILE = "control-plane.db";
const SCHEMA_VERSION = 1;
const BUSY_TIMEOUT_MS = 5000;

/** Rows of one collection, oldest first. The key must be unique and stable for the life of the item. */
export interface StateRow {
  key: string;
  data: string;
}
export type StateRows = Record<string, StateRow[]>;

interface SavedRow {
  seq: number;
  data: string;
}

/**
 * Durable rows for the control plane, on Node's synchronous SQLite.
 *
 * The class remembers what it last read. A write takes the SQLite write lock, changes only the rows that differ
 * from that copy, and refuses with STORE_CONFLICT when another process changed the same row in the meantime.
 *
 * The file is opened for each operation and closed again. An open costs a few milliseconds, and in return no
 * handle outlives a crash, blocks a backup, or needs a `close()` call.
 */
export class StateDatabase {
  readonly file: string;
  private saved = new Map<string, Map<string, SavedRow>>();
  private revision = -1;
  private active: DatabaseSync | undefined;

  constructor(private readonly dataDir: string) {
    this.file = join(dataDir, STATE_DB_FILE);
  }

  get inTransaction(): boolean {
    return this.active !== undefined;
  }

  /** Runs `work` while holding the write lock. Everything is rolled back when it throws. */
  transaction<T>(work: () => T): T {
    if (this.active) return work();
    return this.open((db) => {
      db.exec("BEGIN IMMEDIATE");
      this.active = db;
      try {
        this.migrate(db);
        const result = work();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        // What was remembered may describe rolled-back rows, so the next read must reload.
        this.revision = -1;
        if (db.isTransaction) db.exec("ROLLBACK");
        throw error;
      } finally {
        this.active = undefined;
      }
    });
  }

  /** Returns every row when the database changed since the last read or write, otherwise undefined. */
  readIfChanged(): StateRows | undefined {
    if (this.active) return this.read(this.active);
    if (!existsSync(this.file)) return undefined;
    return this.open((db) => {
      db.exec("BEGIN");
      try {
        return this.read(db);
      } finally {
        db.exec("COMMIT");
      }
    });
  }

  /** Stores the difference between `rows` and the last known rows. Must run inside `transaction`. */
  write(rows: StateRows): void {
    const db = this.active;
    if (!db) throw new Error("StateDatabase.write needs a transaction.");
    const foreign = this.currentRevision(db) !== this.revision;
    const select = db.prepare("SELECT data FROM records WHERE collection = ? AND key = ?");
    const upsert = db.prepare(
      "INSERT INTO records (collection, key, seq, data) VALUES (?, ?, ?, ?) ON CONFLICT (collection, key) DO UPDATE SET seq = excluded.seq, data = excluded.data",
    );
    const remove = db.prepare("DELETE FROM records WHERE collection = ? AND key = ?");
    let seq = Number((db.prepare("SELECT COALESCE(MAX(seq), 0) AS seq FROM records").get() as { seq: number }).seq);
    let changed = false;

    const assertUntouched = (collection: string, key: string, known: SavedRow | undefined): void => {
      if (!foreign) return;
      const current = (select.get(collection, key) as { data: string } | undefined)?.data;
      if (current !== known?.data) {
        throw new XvoisError("STORE_CONFLICT", `Another process changed the same ${collection} entry. Nothing was saved. Try again.`);
      }
    };

    const next = new Map<string, Map<string, SavedRow>>();
    for (const [collection, items] of Object.entries(rows)) {
      const known = this.saved.get(collection) ?? new Map<string, SavedRow>();
      const kept = new Map<string, SavedRow>();
      let last = 0;
      for (const { key, data } of items) {
        if (kept.has(key)) throw new Error(`Duplicate ${collection} key.`);
        const before = known.get(key);
        // An item that moved behind a newer one gets a new sequence number, so the order survives a reload.
        const position = before && before.seq > last ? before.seq : ++seq;
        if (!before || before.data !== data || before.seq !== position) {
          assertUntouched(collection, key, before);
          upsert.run(collection, key, position, data);
          changed = true;
        }
        last = position;
        kept.set(key, { seq: position, data });
      }
      for (const [key, before] of known) {
        if (kept.has(key)) continue;
        assertUntouched(collection, key, before);
        remove.run(collection, key);
        changed = true;
      }
      next.set(collection, kept);
    }
    if (!changed) return;
    db.exec("UPDATE meta SET value = value + 1 WHERE key = 'revision'");
    this.saved = next;
    // With foreign changes the copy is still incomplete: leave the revision unknown so the next read reloads.
    this.revision = foreign ? -1 : this.currentRevision(db);
  }

  getMeta(key: string): string | undefined {
    const db = this.active;
    if (!db) throw new Error("StateDatabase.getMeta needs a transaction.");
    const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string | number } | undefined;
    return row === undefined ? undefined : String(row.value);
  }

  setMeta(key: string, value: string): void {
    const db = this.active;
    if (!db) throw new Error("StateDatabase.setMeta needs a transaction.");
    db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  private read(db: DatabaseSync): StateRows | undefined {
    const revision = this.currentRevision(db);
    if (revision === this.revision) return undefined;
    const rows: StateRows = {};
    const saved = new Map<string, Map<string, SavedRow>>();
    for (const row of db.prepare("SELECT collection, key, seq, data FROM records ORDER BY seq").iterate()) {
      const { collection, key, seq, data } = row as unknown as { collection: string; key: string; seq: number; data: string };
      let list = rows[collection];
      let known = saved.get(collection);
      if (!list || !known) {
        list = [];
        known = new Map();
        rows[collection] = list;
        saved.set(collection, known);
      }
      list.push({ key, data });
      known.set(key, { seq, data });
    }
    this.saved = saved;
    this.revision = revision;
    return rows;
  }

  private currentRevision(db: DatabaseSync): number {
    return Number((db.prepare("SELECT value FROM meta WHERE key = 'revision'").get() as { value: number }).value);
  }

  private migrate(db: DatabaseSync): void {
    const { user_version: version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
    if (version === SCHEMA_VERSION) return;
    if (version !== 0) {
      throw new XvoisError(
        "CONFIG_ERROR",
        `The control plane database uses format ${version}. This version reads format ${SCHEMA_VERSION}.`,
      );
    }
    db.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value) WITHOUT ROWID;
      INSERT INTO meta (key, value) VALUES ('revision', 0);
      CREATE TABLE records (
        collection TEXT NOT NULL,
        key TEXT NOT NULL,
        seq INTEGER NOT NULL,
        data TEXT NOT NULL,
        PRIMARY KEY (collection, key)
      );
      CREATE INDEX records_seq ON records (seq);
      PRAGMA user_version = ${SCHEMA_VERSION};
    `);
  }

  private open<T>(work: (db: DatabaseSync) => T): T {
    const created = !existsSync(this.file);
    let db: DatabaseSync | undefined;
    try {
      if (created) mkdirSync(this.dataDir, { recursive: true });
      db = new DatabaseSync(this.file, { timeout: BUSY_TIMEOUT_MS });
      if (created) restrictFile(this.file);
      return work(db);
    } catch (error) {
      const code = (error as { errcode?: number }).errcode;
      // SQLITE_BUSY and SQLITE_LOCKED, including their extended codes.
      if (code !== undefined && ((code & 0xff) === 5 || (code & 0xff) === 6)) {
        throw new XvoisError("STORE_CONFLICT", "The control plane database is in use by another process. Try again.");
      }
      if (code !== undefined) {
        throw new XvoisError("CONFIG_ERROR", `The control plane database failed: ${(error as Error).message} (${this.file})`);
      }
      throw error;
    } finally {
      db?.close();
    }
  }
}
