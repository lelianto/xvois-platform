import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { XvoisError } from "@xvois/shared";
import type { Store } from "@xvois/store";
import { z } from "zod";

const DAY_MS = 86_400_000;
/** Each of these records has `expiresOn`, the day after which nothing reads it any more. */
const EXPIRING = ["sessions", "signin_flows", "email_codes", "signin_limits"];
const SWEEP_DAYS = 14;
const SWEEP_PAGE = 200;

/** One hash over several values. JSON keeps ["ab", "c"] apart from ["a", "bc"]. */
export const digest = (...parts: string[]): string => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/** 256 random bits, safe in a cookie and in a URL. */
export const randomToken = (): string => randomBytes(32).toString("base64url");
export const isToken = (value: unknown): value is string => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);

export function sameText(left: string, right: string): boolean {
  const [a, b] = [Buffer.from(left), Buffer.from(right)];
  return a.length === b.length && timingSafeEqual(a, b);
}

const email = z.email().max(254);

/** Plain ASCII addresses only, so two addresses that look the same are the same. */
export function normalizeEmail(value: string): string {
  const parsed = email.safeParse(value.trim().toLowerCase());
  if (!parsed.success) throw new XvoisError("INVALID_ARGUMENTS", "Enter a full email address, for example ana@shop.com.");
  return parsed.data;
}

export const expiresOn = (at: number): string => new Date(at).toISOString().slice(0, 10);

/** For the daily job. Removes sessions, codes and counters that ran out. Safe to repeat. Returns how many it removed. */
export async function removeExpiredSignInData(store: Store, now = Date.now()): Promise<number> {
  let removed = 0;
  for (const collection of EXPIRING) {
    for (let day = 1; day <= SWEEP_DAYS; day += 1) {
      const where = { field: "expiresOn", value: expiresOn(now - day * DAY_MS) };
      for (;;) {
        const found = await store.list(collection, { where, limit: SWEEP_PAGE });
        if (found.length === 0) break;
        await store.transaction(async (tx) => {
          for (const { id } of found) tx.delete(collection, id);
        });
        removed += found.length;
      }
    }
  }
  return removed;
}
