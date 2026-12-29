// Makes one file of the program that reads websites in a thread of its own (packages/onboarding/src/isolated-reader.ts).
// Next.js cannot place a server thread next to its own files, so this runs after `next build`.
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
await build({
  entryPoints: [resolve(root, "packages/onboarding/src/reader-worker.ts")],
  outfile: resolve(root, "apps/web/.next/reader-worker.mjs"),
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  // Some packages in it still call require().
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  external: ["@google-cloud/firestore"],
  logLevel: "warning",
});
