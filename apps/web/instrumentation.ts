import type { Instrumentation } from "next";

// The imports stay inside `if (NEXT_RUNTIME === "nodejs")`. After an early return instead, `next dev` still bundles
// them for the edge runtime, and Firestore and Playwright do not build there.

/** Runs once when the server starts, before the first request. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const [{ checkStartup }, { logError, logInfo }] = await Promise.all([import("./lib/server/startup"), import("./lib/server/log")]);
    try {
      for (const line of checkStartup(process.env)) logInfo(line);
      const { VOIS_LIVE, voisLiveFromEnv } = await import("./lib/server/vois-live");
      Object.assign(globalThis, { [VOIS_LIVE]: voisLiveFromEnv(process.env) });
    } catch (error) {
      // Better no server than one where an aid for tests stands in for a real check.
      logError("The server does not start", error);
      process.exit(1);
    }
  }
}

/** Errors of pages and routes that nothing else caught. The query stays out, because it can hold a code. */
export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { logError } = await import("./lib/server/log");
    logError(`${request.method} ${request.path.split("?")[0]} failed (${context.routePath})`, error);
  }
};
