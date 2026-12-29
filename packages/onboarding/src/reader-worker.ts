import { parentPort, workerData } from "node:worker_threads";
import { XvoisError } from "@xvois/shared";
import type { ReaderAnswer, ReaderTask } from "./isolated-reader.js";
import { createWebsiteReader } from "./website-reader.js";

/** Runs in its own thread and reads one website. As long as this beat comes, no page keeps the thread busy. */
const { siteUrl, options, allowLoopback, limits, beatMs } = workerData as ReaderTask;
const say = (answer: ReaderAnswer) => parentPort?.postMessage(answer);
const beat = setInterval(() => say({ beat: true }), beatMs);
try {
  say({ content: await createWebsiteReader({ ...limits, allowLoopback }).read(siteUrl, options) });
} catch (error) {
  const known = error instanceof XvoisError;
  say({ error: { code: known ? error.code : "ACTION_FAILED", message: known ? error.message : String(error) } });
} finally {
  clearInterval(beat);
}
