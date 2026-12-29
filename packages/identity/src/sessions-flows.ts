import type { Store } from "@xvois/store";
import { digest, expiresOn, isToken, randomToken } from "./accounts-keys.js";

const FLOWS = "signin_flows";

/** A step that starts now and ends with a second request of the same browser, for example a passkey challenge. */
export interface Flows {
  /** Returns the value for a cookie. `extra` is a second value that the answer must bring, such as the OAuth state. */
  start(kind: string, data: Record<string, unknown>, options: { ttlMs: number; extra?: string }): Promise<string>;
  /** Gives the data once. Undefined when it was used, ran out, or belongs to another browser. */
  take<T>(kind: string, token: string | undefined, extra?: string): Promise<T | undefined>;
}

export function createFlows(options: { store: Store; now?: () => number }): Flows {
  const now = options.now ?? Date.now;
  return {
    async start(kind, data, { ttlMs, extra = "" }) {
      const token = randomToken();
      const expiresAt = now() + ttlMs;
      await options.store.transaction(async (tx) =>
        tx.set(FLOWS, digest(kind, token, extra), { data, expiresAt, expiresOn: expiresOn(expiresAt) }),
      );
      return token;
    },
    async take<T>(kind: string, token: string | undefined, extra = "") {
      if (!isToken(token)) return undefined;
      const id = digest(kind, token, extra);
      return options.store.transaction(async (tx) => {
        const found = await tx.get<{ data: T; expiresAt: number }>(FLOWS, id);
        if (!found) return undefined;
        tx.delete(FLOWS, id);
        return found.expiresAt > now() ? found.data : undefined;
      });
    },
  };
}
