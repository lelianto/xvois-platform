import type { Store } from "@xvois/store";
import { logError } from "./log";

const KEEP_MS = 10_000;

/** For uptime checks: can this server answer, and does its store answer it? The store is asked at most every 10 seconds. */
export function createHealth(options: {
  store: () => Store;
  timeoutMs?: number;
  now?: () => number;
  onError?: (error: unknown) => void;
}): () => Promise<Response> {
  const now = options.now ?? Date.now;
  const onError = options.onError ?? ((error: unknown) => logError("health check failed", error));
  let last: { at: number; ok: Promise<boolean> } | undefined;

  async function check(): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        options.store().get("health", "check"),
        new Promise((_, fail) => {
          timer = setTimeout(() => fail(new Error("The store did not answer in time.")), options.timeoutMs ?? 3_000);
        }),
      ]);
      return true;
    } catch (error) {
      onError(error);
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  return async () => {
    if (!last || now() - last.at >= KEEP_MS) last = { at: now(), ok: check() };
    const ok = await last.ok;
    return Response.json({ status: ok ? "ok" : "unavailable" }, { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } });
  };
}
