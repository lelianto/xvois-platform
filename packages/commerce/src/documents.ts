import type { StoreDocument } from "@xvois/store";

/** Drops `undefined` values, which some stores refuse, and gives the store a plain JSON record. */
export function toDocument(value: object): StoreDocument {
  return JSON.parse(JSON.stringify(value)) as StoreDocument;
}

export const systemClock = (): string => new Date().toISOString();
