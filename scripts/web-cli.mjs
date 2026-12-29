// Runs Next.js commands for apps/web with a cross-platform WASM SWC fallback. `start` and `dev` use web-server.mjs.
// On machines where the native SWC binary is unavailable or blocked, keeping the
// wasm package directory in NEXT_TEST_WASM_DIR lets Next load it from node_modules.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const nextBin = resolve(root, "node_modules/next/dist/bin/next");
const wasmDir = resolve(root, "node_modules/@next/swc-wasm-nodejs");
const env = { ...process.env, NEXT_TELEMETRY_DISABLED: "1" };
if (existsSync(wasmDir)) env.NEXT_TEST_WASM_DIR = wasmDir;

const args = process.argv.slice(2);
const program = args[0] === "start" || args[0] === "dev" ? resolve(root, "scripts/web-server.mjs") : nextBin;
const child = spawn(process.execPath, [program, ...args], {
  cwd: resolve(root, "apps/web"),
  env,
  stdio: "inherit",
});
child.on("error", (error) => {
  console.error(error.message);
  process.exit(1);
});
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
