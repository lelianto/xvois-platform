import { XvoisError } from "@xvois/shared";
import type { ListOptions, StoreDocument, StoreTransaction } from "./types.js";

// One set of rules for all stores, taken from the strictest one (Firestore), so code that passes its tests on
// MemoryStore cannot fail on Firestore later.
const COLLECTION = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;
const ID = /^(?!\.{1,2}$)(?!__.*__$)[\x20-\x2e\x30-\x7e]{1,1000}$/;
const FIELD = /^(?!__.*__$)[A-Za-z_][A-Za-z0-9_]{0,99}$/;
const MAX_DOCUMENT_BYTES = 900_000;
const MAX_FILTER_BYTES = 1_500;

export type Scalar = string | number | boolean;

function invalid(message: string): XvoisError {
  return new XvoisError("INVALID_ARGUMENTS", message);
}

function canFilterBy(value: unknown): value is Scalar {
  if (typeof value === "string") return Buffer.byteLength(value) <= MAX_FILTER_BYTES;
  return typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value));
}

export function checkCollection(collection: string): void {
  if (!COLLECTION.test(collection)) throw invalid(`Invalid collection name: ${JSON.stringify(collection)}`);
}

export function checkKey(collection: string, id: string): void {
  checkCollection(collection);
  if (!ID.test(id)) throw invalid('A document id needs 1 to 1000 printable ASCII characters without "/".');
}

export function toJson(data: StoreDocument): string {
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw invalid("A stored document must be an object.");
  let json: string;
  try {
    json = JSON.stringify(data);
  } catch {
    throw invalid("A stored document must be valid JSON.");
  }
  if (Buffer.byteLength(json) > MAX_DOCUMENT_BYTES) throw invalid(`A stored document is limited to ${MAX_DOCUMENT_BYTES} bytes.`);
  return json;
}

/** The top-level values that `list` can filter on. */
export function filterFields(json: string): Array<[field: string, value: Scalar]> {
  const entries = Object.entries(JSON.parse(json) as StoreDocument);
  return entries.filter((entry): entry is [string, Scalar] => FIELD.test(entry[0]) && canFilterBy(entry[1]));
}

export function checkList(collection: string, options: ListOptions): { where: ListOptions["where"]; after: string; limit: number } {
  checkCollection(collection);
  const { where, after = "", limit = 50 } = options;
  if (after !== "") checkKey(collection, after);
  if (where && !FIELD.test(where.field)) throw invalid(`Cannot filter by field ${JSON.stringify(where.field)}.`);
  if (where && !canFilterBy(where.value)) throw invalid(`Cannot filter ${where.field} by this value.`);
  return { where, after, limit: Number.isFinite(limit) ? Math.max(1, Math.min(500, Math.floor(limit))) : 50 };
}

export interface PendingWrite {
  collection: string;
  id: string;
  /** Undefined deletes the document. */
  json: string | undefined;
}

/** Runs `work` once and collects its writes. The store then applies them together, or not at all. */
export async function collectWrites<T>(
  read: (collection: string, id: string) => Promise<string | undefined>,
  work: (tx: StoreTransaction) => Promise<T>,
): Promise<{ result: T; writes: PendingWrite[] }> {
  const writes: PendingWrite[] = [];
  let ended = false;
  const checkUse = (collection: string, id: string) => {
    if (ended) throw new XvoisError("STORE_CONFLICT", "The transaction has ended.");
    checkKey(collection, id);
  };
  const tx: StoreTransaction = {
    get: async <D extends StoreDocument>(collection: string, id: string) => {
      checkUse(collection, id);
      if (writes.length > 0) throw new XvoisError("STORE_CONFLICT", "Transaction reads must come before writes.");
      const json = await read(collection, id);
      return json === undefined ? undefined : (JSON.parse(json) as D);
    },
    set: (collection, id, data) => {
      checkUse(collection, id);
      writes.push({ collection, id, json: toJson(data) });
    },
    delete: (collection, id) => {
      checkUse(collection, id);
      writes.push({ collection, id, json: undefined });
    },
  };
  try {
    return { result: await work(tx), writes };
  } finally {
    ended = true;
  }
}
