/** /provider and /actions need a server on the owner's computer, so a public deployment hides them. */
export function localToolsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.NODE_ENV !== "production" || env.XVOIS_LOCAL_TOOLS === "true";
}
