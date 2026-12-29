import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { XVOIS_VERSION } from "../src/index.js";

describe("package version", () => {
  it("is derived from the root package.json instead of being duplicated", () => {
    const root = JSON.parse(readFileSync(resolve(process.cwd(), "package.json"), "utf8")) as { version?: string };
    expect(XVOIS_VERSION).toBe(root.version);
    expect(XVOIS_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
