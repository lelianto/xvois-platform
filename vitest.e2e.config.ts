import { defineConfig } from "vitest/config";

/** Browser tests. They drive the built site in Chrome, so run `npm run build:web` first. */
export default defineConfig({
  test: {
    include: ["apps/web/e2e/**/*.test.ts"],
    globalSetup: ["apps/web/e2e/server.ts"],
    environment: "node",
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // One Chrome and one server are enough for every file.
    fileParallelism: false,
  },
});
