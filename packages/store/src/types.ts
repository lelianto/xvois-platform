/** A stored record: a JSON object of at most 900,000 bytes. Fields set to `undefined` are dropped. */
export type StoreDocument = Record<string, unknown>;

export interface ListOptions {
  /**
   * Equality filter on one top-level field, named like an identifier, with a string (at most 1,500 bytes), number, or
   * boolean value. Longer strings are stored but cannot be found. Implementations must push it into the query.
   */
  where?: { field: string; value: string | number | boolean };
  /** Return ids strictly greater than this one. */
  after?: string;
  /** 1..500. Defaults to 50. */
  limit?: number;
}

/** All reads must happen before the first write. Writes apply together, or not at all. */
export interface StoreTransaction {
  get<T extends StoreDocument>(collection: string, id: string): Promise<T | undefined>;
  set(collection: string, id: string, data: StoreDocument): void;
  delete(collection: string, id: string): void;
}

/**
 * An id has 1 to 1000 printable ASCII characters without "/", and is not ".", "..", or "__x__". Hash other values.
 * Results are ordered by id. Returned documents are copies, never live references.
 */
export interface Store {
  get<T extends StoreDocument>(collection: string, id: string): Promise<T | undefined>;
  list<T extends StoreDocument>(collection: string, options?: ListOptions): Promise<Array<{ id: string; data: T }>>;
  /**
   * `work` may run more than once, so it must not have side effects outside the transaction. One store runs its
   * transactions one at a time: `work` must not call a service, or wait for another transaction, which never starts.
   */
  transaction<T>(work: (tx: StoreTransaction) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
