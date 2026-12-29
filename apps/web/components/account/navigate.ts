/** Where a person lands after signing in when no page asked for it. */
export const AFTER_SIGN_IN = "/sites";

/** Loads a page anew, so nothing of the session before stays on it. Refuses addresses that would run as a script. */
export function go(address: string): void {
  if (/^(javascript|data|vbscript|blob):$/.test(new URL(address, window.location.href).protocol)) return;
  window.location.assign(address);
}

export function currentPath(): string {
  return window.location.pathname + window.location.search;
}

export function signInPath(next: string): string {
  return `/signin?next=${encodeURIComponent(next)}`;
}

/** `?next=` comes from outside, so only a page of this site is accepted. */
export function localPath(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/")) return AFTER_SIGN_IN;
  try {
    // The browser drops tabs and turns "\" into "/", so the check uses the address as the browser would read it.
    const base = "https://xvois.invalid";
    const url = new URL(value, base);
    const path = url.pathname + url.search + url.hash;
    if (url.origin !== base || path.startsWith("//") || /^\/(signin|api)(\/|$)/.test(url.pathname)) return AFTER_SIGN_IN;
    return path;
  } catch {
    return AFTER_SIGN_IN;
  }
}
