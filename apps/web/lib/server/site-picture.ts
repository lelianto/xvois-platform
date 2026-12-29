import { fetchRobotsPolicy, safeFetchHtml, type SafeFetchOptions } from "@xvois/compiler";
import { guardedRequest, XVOIS_VERSION } from "@xvois/shared";

/**
 * The picture that a website chose for links to it, such as `og:image`. The owner's pages show it, and the browser gets it from
 * XVOIS: the pages allow no pictures from elsewhere, and the website never learns who looks at it.
 */
export interface SitePictures {
  /** Undefined when the website names no picture, or one that cannot be read. */
  read(origin: string): Promise<SitePicture | undefined>;
}
export interface SitePicture {
  type: string;
  body: Uint8Array<ArrayBuffer>;
}

const MAX_BYTES = 4_000_000;
const MAX_PAGE_BYTES = 3_000_000;
/** A page says this in its head, so the rest of a long page is not searched. */
const MAX_HTML = 300_000;
const MAX_TAGS = 200;
const MAX_TAG = 4_000;
/** The best one first. */
const NAMES = ["og:image:secure_url", "og:image", "og:image:url", "twitter:image", "twitter:image:src"];
const ATTRIBUTE = /([a-z:_-]{1,40})\s{0,8}=\s{0,8}("[^"]*"|'[^']*'|[^\s"'>]+)/gi;

/** The end of a tag that starts at 0. A `>` between quotes does not count. */
function endOfTag(text: string): number {
  let quote = "";
  for (let index = 0; index < text.length; index += 1) {
    const character = text.charAt(index);
    if (quote) quote = character === quote ? "" : quote;
    else if (character === '"' || character === "'") quote = character;
    else if (character === ">") return index;
  }
  return -1;
}

/**
 * The address of the picture in a page. A stranger wrote the page, and some pages keep an HTML parser busy for minutes. This only
 * looks for `<meta`, so its time depends on the length alone.
 */
export function pictureAddress(html: string, pageUrl: string): string | undefined {
  const head = html.slice(0, MAX_HTML);
  const found = new Map<string, string>();
  const tags = /<meta\s/gi;
  for (let count = 0; count < MAX_TAGS; count += 1) {
    const start = tags.exec(head)?.index;
    if (start === undefined) break;
    const rest = head.slice(start, start + MAX_TAG);
    const end = endOfTag(rest);
    if (end < 0) continue;
    const attributes = new Map<string, string>();
    for (const [, name = "", value = ""] of rest.slice(0, end).matchAll(ATTRIBUTE)) {
      attributes.set(name.toLowerCase(), value.replace(/^(["'])(.*)\1$/s, "$2"));
    }
    const name = (attributes.get("property") ?? attributes.get("name") ?? "").trim().toLowerCase();
    const content = attributes.get("content")?.trim();
    if (content && NAMES.includes(name) && !found.has(name)) found.set(name, content.replace(/&(?:amp|#38|#x26);/gi, "&"));
  }
  for (const name of NAMES) {
    const address = found.get(name);
    if (!address || !URL.canParse(address, pageUrl)) continue;
    const url = new URL(address, pageUrl);
    if (url.protocol === "https:" || url.protocol === "http:") return url.href;
  }
  return undefined;
}

/** What the bytes are, whatever the website says. SVG is left out, because it can hold scripts. */
export function pictureType(bytes: Uint8Array): string | undefined {
  const text = String.fromCharCode(...bytes.subarray(0, 12));
  if (text.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (text.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (text.startsWith("GIF87a") || text.startsWith("GIF89a")) return "image/gif";
  if (text.startsWith("RIFF") && text.slice(8) === "WEBP") return "image/webp";
  if (text.slice(4) === "ftypavif") return "image/avif";
  return undefined;
}

export function createSitePictures(network: Pick<SafeFetchOptions, "allowLoopback" | "resolver" | "fetchImpl">): SitePictures {
  return {
    async read(origin) {
      const home = `${origin}/`;
      const robots = await fetchRobotsPolicy(origin, { ...network, timeoutMs: 5_000 });
      if (!robots.isAllowed(home)) return undefined;
      const page = await safeFetchHtml(home, { ...network, maxBytes: MAX_PAGE_BYTES, timeoutMs: 8_000 });
      const address = pictureAddress(page.body, page.url);
      if (!address) return undefined;
      const answer = await guardedRequest(address, {
        ...network,
        maxRedirects: 3,
        maxBytes: MAX_BYTES,
        timeoutMs: 8_000,
        headers: { accept: "image/avif,image/webp,image/png,image/jpeg,image/gif", "user-agent": `XVOIS-Compiler/${XVOIS_VERSION}` },
      });
      const type = answer.status === 200 ? pictureType(answer.body) : undefined;
      return type ? { type, body: new Uint8Array(answer.body) } : undefined;
    },
  };
}

/** The answer for the page. "No picture" is a normal answer, so the browser reports no problem and shows its placeholder. */
export async function pictureResponse(read: () => Promise<SitePicture | undefined>): Promise<Response> {
  const headers = (seconds: number) => ({
    // Only for the owner who asked, so never in a cache that others share.
    "Cache-Control": `private, max-age=${seconds}`,
    "Cross-Origin-Resource-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
  });
  try {
    const picture = await read();
    if (!picture) return new Response(null, { status: 204, headers: headers(3_600) });
    return new Response(picture.body, { headers: { ...headers(86_400), "Content-Type": picture.type } });
  } catch {
    // The website is slow or away. Its card shows the placeholder, and a later visit tries again.
    return new Response(null, { status: 204, headers: headers(300) });
  }
}
