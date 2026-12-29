import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": resolve(import.meta.dirname, "apps/web") } },
  oxc: { jsx: { runtime: "automatic" } },
  test: {
    include: ["packages/**/test/**/*.test.ts", "apps/**/test/**/*.test.{ts,tsx}"],
    environment: "node",
    testTimeout: 15_000,
  },
});
