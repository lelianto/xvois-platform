import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const PACKAGE_FILES = [
  "package.json",
  "apps/cli/package.json",
  "apps/web/package.json",
  "packages/ai/package.json",
  "packages/compiler/package.json",
  "packages/control-plane/package.json",
  "packages/protocol-adapters/package.json",
  "packages/runtime/package.json",
  "packages/shared/package.json",
  "packages/trust/package.json",
];

describe("workspace package versions", () => {
  it("keeps every workspace package on the root version", async () => {
    const versions = await Promise.all(
      PACKAGE_FILES.map(async (file) => {
        const parsed = JSON.parse(await readFile(resolve(process.cwd(), file), "utf8")) as { version?: string };
        return { file, version: parsed.version };
      }),
    );
    const rootVersion = versions[0]?.version;
    expect(rootVersion).toBe("0.2.0");
    for (const item of versions) {
      expect(item.version, item.file).toBe(rootVersion);
    }
  });

  it("ships build, lint, format, verify scripts and CI", async () => {
    const root = JSON.parse(await readFile(resolve(process.cwd(), "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };
    for (const script of ["build", "build:web", "typecheck", "lint", "format", "verify"]) {
      expect(root.scripts?.[script], script).toBeTruthy();
    }
    expect(root.scripts?.typecheck).toContain("-w @xvois/web");
    const workflow = await readFile(resolve(process.cwd(), ".github/workflows/ci.yml"), "utf8");
    expect(workflow).toContain("npm run verify");
  });
});
