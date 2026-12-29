import { readFile } from "node:fs/promises";
import { isLoopbackHostname, XvoisError } from "@xvois/shared";
import type { TxtLookup } from "@xvois/trust";

export interface TestAid {
  /** Answers from a file in place of real DNS. */
  lookupTxt?: TxtLookup;
  /** Accepts sites such as `http://shop.localhost:4567`. */
  allowLoopback: boolean;
}

/**
 * Lets a browser test set up a site on this computer. `XVOIS_TEST_DNS_FILE` is a JSON file such as
 * `{ "_xvois-challenge.shop.localhost": ["xvois-verification=..."] }`, read again for every lookup.
 * Throws `CONFIG_ERROR` anywhere else, because each of the two makes the proof of a domain worthless.
 */
export function testAidFromEnv(env: Record<string, string | undefined>): TestAid {
  const file = env.XVOIS_TEST_DNS_FILE?.trim();
  const allowLoopback = env.XVOIS_ALLOW_LOOPBACK_SITES?.trim() === "true";
  if (!file && !allowLoopback) return { allowLoopback: false };
  const names = [file && "XVOIS_TEST_DNS_FILE", allowLoopback && "XVOIS_ALLOW_LOOPBACK_SITES"].filter(Boolean).join(" and ");
  const publicUrl = env.XVOIS_PUBLIC_URL ?? "";
  const local = URL.canParse(publicUrl) && isLoopbackHostname(new URL(publicUrl).hostname);
  if (env.K_SERVICE || !local) {
    throw new XvoisError("CONFIG_ERROR", `${names} only works in tests, with XVOIS_PUBLIC_URL on this computer. Remove it.`);
  }
  return { allowLoopback, ...(file ? { lookupTxt: txtFromFile(file) } : {}) };
}

function txtFromFile(file: string): TxtLookup {
  return async (name) => {
    let records: unknown;
    try {
      records = JSON.parse(await readFile(file, "utf8"));
    } catch {
      throw new XvoisError("FETCH_FAILED", "The test file with DNS records could not be read.");
    }
    const found = typeof records === "object" && records !== null && Object.hasOwn(records, name) ? Reflect.get(records, name) : [];
    const values = (Array.isArray(found) ? found : []).filter((value): value is string => typeof value === "string");
    return { agreed: values, seen: values };
  };
}
