import { nodeBuiltin } from "./node-builtin.js";

function readRootVersion(): string {
  try {
    const packagePath = nodeBuiltin("node:url").fileURLToPath(new URL("../../../package.json", import.meta.url));
    const parsed = JSON.parse(nodeBuiltin("node:fs").readFileSync(packagePath, "utf8")) as { version?: unknown };
    if (typeof parsed.version === "string" && parsed.version.trim() !== "") return parsed.version;
  } catch {
    // Fall through to the safe default below.
  }
  return "0.0.0";
}

/** Single source of truth for the product version, read from the root package.json. */
export const XVOIS_VERSION: string = readRootVersion();
