import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const ASSET_PATH_PATTERN = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;

export const BROWSER_FONT_ASSETS = ["mona-sans-latin-wght-normal.woff2"] as const;

/** Resolves a static browser asset from both src (tsx) and dist (compiled). */
export function browserAssetPath(name: string): string {
  const segments = name.split("/");
  if (!ASSET_PATH_PATTERN.test(name) || segments.some((segment) => segment === ".." || segment === ".")) {
    throw new Error(`Invalid browser asset name: ${name}`);
  }
  // Works from apps/cli/src (tsx) and apps/cli/dist (compiled): both resolve to apps/cli/browser.
  return fileURLToPath(new URL(`../browser/${name}`, import.meta.url));
}

export async function readBrowserAsset(name: string): Promise<string> {
  return readFile(browserAssetPath(name), "utf8");
}

export async function readBrowserFonts(): Promise<Map<string, Buffer>> {
  const fonts = new Map<string, Buffer>();
  for (const name of BROWSER_FONT_ASSETS) {
    fonts.set(name, await readFile(browserAssetPath(`fonts/${name}`)));
  }
  return fonts;
}
