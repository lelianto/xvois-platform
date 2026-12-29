import { Worker } from "node:worker_threads";
import { XvoisError, type XvoisErrorCode } from "@xvois/shared";
import type { SiteContent } from "./content-store.js";
import type { WebsiteReader, WebsiteReaderOptions } from "./website-reader.js";

/** How much of a website is read. Left out, the reader uses its own limits. */
export type ReaderLimits = Pick<WebsiteReaderOptions, "maxPages" | "timeoutMs" | "budgetMs" | "maxRequests">;

export interface ReaderTask {
  siteUrl: string;
  options: Parameters<WebsiteReader["read"]>[1];
  allowLoopback: boolean;
  limits: ReaderLimits;
  beatMs: number;
}
export type ReaderAnswer = { beat: true } | { content: SiteContent } | { error: { code: string; message: string } };

const BEAT_MS = 250;
const MAX_MEMORY_MB = 192;
/** For what a page needs only for a moment. Without a limit each thread takes far more, and reads no faster. */
const MAX_YOUNG_MEMORY_MB = 16;
/** The only names that the thread gets. Without them Windows puts temporary files into a folder named "undefined". */
const TEMPORARY = Object.fromEntries(["TEMP", "TMP", "TMPDIR"].flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])));

/**
 * Reads each website in a thread of its own. A stranger chooses the page, and there are pages of 1 MB that keep an HTML parser
 * busy for minutes. In the thread of the server that would stop every other visitor. Here such a page only ends its own
 * thread. The thread does not get the environment, so there is no secret in it.
 */
export function createIsolatedReader(options: {
  /** `reader-worker.ts`, built as one file, or the source with `execArgv` for a loader. */
  script: string | URL;
  execArgv?: string[];
  allowLoopback: boolean;
  /** A page may keep the thread busy for this long. */
  stuckMs?: number;
  /** For the whole website. More than the reader's own limit, so that normally the reader decides. */
  totalMs?: number;
  limits?: ReaderLimits;
}): WebsiteReader {
  const { script, execArgv = [], allowLoopback, stuckMs = 10_000, totalMs = 75_000, limits = {} } = options;
  return {
    read: (siteUrl, given) =>
      new Promise((done, fail) => {
        const task: ReaderTask = { siteUrl, options: given, allowLoopback, limits, beatMs: BEAT_MS };
        const worker = new Worker(script, {
          workerData: task,
          execArgv,
          env: TEMPORARY,
          resourceLimits: { maxOldGenerationSizeMb: MAX_MEMORY_MB, maxYoungGenerationSizeMb: MAX_YOUNG_MEMORY_MB },
        });
        const end = (settle: () => void) => {
          clearTimeout(stuck);
          clearTimeout(total);
          worker.removeAllListeners();
          // An error while the thread stops has nobody to go to any more.
          worker.on("error", () => undefined);
          void worker.terminate();
          settle();
        };
        const tooLong = () => end(() => fail(new XvoisError("FETCH_TIMEOUT", "Reading this website took too long.")));
        let stuck = setTimeout(tooLong, stuckMs);
        const total = setTimeout(tooLong, totalMs);
        worker.on("message", (answer: ReaderAnswer) => {
          if ("beat" in answer) {
            clearTimeout(stuck);
            stuck = setTimeout(tooLong, stuckMs);
          } else if ("content" in answer) end(() => done(answer.content));
          else end(() => fail(new XvoisError(answer.error.code as XvoisErrorCode, answer.error.message)));
        });
        worker.on("error", (error: Error & { code?: string }) => {
          const full = error.code === "ERR_WORKER_OUT_OF_MEMORY";
          end(() => fail(full ? new XvoisError("RESPONSE_TOO_LARGE", "This website is too large to read.") : error));
        });
        worker.on("exit", () => end(() => fail(new Error("The reader stopped without an answer."))));
      }),
  };
}
