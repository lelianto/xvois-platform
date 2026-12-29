import { XvoisError } from "@xvois/shared";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function isLoopbackUrl(url: string): boolean {
  try {
    return LOOPBACK.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** Stops the server when a stand-in for tests is set where real people sign in. */
export function refuseDevelopmentAid(name: string, env: Record<string, string | undefined>, publicUrl: string): void {
  if (env.K_SERVICE || !isLoopbackUrl(publicUrl)) {
    throw new XvoisError("CONFIG_ERROR", `${name} is for tests on this computer only. Remove it from this server.`);
  }
}

export interface Cookies {
  read(request: { headers: Headers }, name: string): string | undefined;
  /** A `Set-Cookie` value. The page cannot read the cookie, and other sites cannot send it with a change. */
  set(name: string, value: string, maxAgeSeconds: number): string;
  clear(name: string): string;
}

/**
 * On https every name starts with `__Host-`, so no other subdomain can plant a cookie. Browsers accept that prefix only
 * on https, so a plain name is used for http on this computer, and only there.
 */
export function createCookies(publicUrl: string): Cookies {
  const plain = new URL(publicUrl).protocol === "http:" && isLoopbackUrl(publicUrl);
  const full = (name: string) => (plain ? name : `__Host-${name}`);
  const attributes = `Path=/; HttpOnly; SameSite=Lax${plain ? "" : "; Secure"}`;
  return {
    read(request, name) {
      const wanted = full(name);
      for (const part of (request.headers.get("cookie") ?? "").split(";")) {
        const at = part.indexOf("=");
        if (at > 0 && part.slice(0, at).trim() === wanted) return part.slice(at + 1).trim();
      }
      return undefined;
    },
    set: (name, value, maxAgeSeconds) => `${full(name)}=${value}; Max-Age=${Math.floor(maxAgeSeconds)}; ${attributes}`,
    clear: (name) => `${full(name)}=; Max-Age=0; ${attributes}`,
  };
}

/** Long enough for the consent request of an agent, and short enough for the headers of a redirect. */
const MAX_PATH = 4_000;

/** A path of this site, or undefined. Everything that a browser could read as another host is refused. */
export function localPath(next: string | null | undefined, publicUrl: string): string | undefined {
  // Browsers drop tabs and line breaks and read "\" as "/", so none of them may be in it.
  if (!next || next.length > MAX_PATH || !/^\/(?!\/)[\x21-\x5b\x5d-\x7e]*$/.test(next)) return undefined;
  const origin = new URL(publicUrl).origin;
  let url: URL;
  try {
    url = new URL(next, origin);
  } catch {
    return undefined;
  }
  // "/.//other.example" only becomes "//other.example" after the dots are resolved.
  if (url.origin !== origin || url.pathname.startsWith("//") || /^\/api(\/|$)/.test(url.pathname)) return undefined;
  return `${url.pathname}${url.search}${url.hash}`;
}
