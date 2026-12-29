/** Elements whose content is text for a browser, so nothing in it can be a tag. */
const RAW = new Set(["title", "style", "script", "noscript"]);
/** Elements that may stand in a head without content. */
const EMPTY = new Set(["html", "head", "meta", "link", "base"]);

interface Tag {
  name: string;
  attributes: Map<string, string>;
  /** The place after `>`. */
  end: number;
}

/** Reads the tag whose name starts at `from`. Undefined when the tag has no end. */
function readTag(html: string, from: number): Tag | undefined {
  const named = /[a-z][^\s/>]*/iy;
  named.lastIndex = from;
  const name = named.exec(html)?.[0].toLowerCase();
  if (!name) return undefined;
  const attributes = new Map<string, string>();
  let at = named.lastIndex;
  for (;;) {
    while (at < html.length && /[\s/]/.test(html.charAt(at))) at += 1;
    if (at >= html.length) return undefined;
    if (html.charAt(at) === ">") return { name, attributes, end: at + 1 };
    const key = /[^\s/>][^\s/>=]*/y;
    key.lastIndex = at;
    const attribute = (key.exec(html)?.[0] ?? "").toLowerCase();
    at = key.lastIndex;
    const equals = /\s*=\s*/y;
    equals.lastIndex = at;
    let value = "";
    if (equals.test(html)) {
      at = equals.lastIndex;
      const quote = html.charAt(at);
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, at + 1);
        if (close < 0) return undefined;
        value = html.slice(at + 1, close);
        at = close + 1;
      } else {
        const bare = /[^\s>]*/y;
        bare.lastIndex = at;
        value = bare.exec(html)?.[0] ?? "";
        at = bare.lastIndex;
      }
    }
    // A browser keeps the first of two attributes with the same name.
    if (!attributes.has(attribute)) attributes.set(attribute, value);
  }
}

function endOfComment(html: string, from: number): number {
  const short = /<!---?>/y;
  short.lastIndex = from;
  if (short.test(html)) return short.lastIndex;
  const close = /--!?>/g;
  close.lastIndex = from + 4;
  return close.test(html) ? close.lastIndex : -1;
}

/**
 * The `content` of each `<meta name="…">` in the head of a page. Reads as a browser does, and stops at the first thing that ends
 * the head. So text from visitors further down never counts, and neither does anything in a comment, a script or a title.
 * When something is unclear it stops too. It goes through the page once, so no page can keep it busy.
 */
export function headMetaValues(html: string, name: string): string[] {
  const found: string[] = [];
  let at = html.startsWith("\uFEFF") ? 1 : 0;
  while (at < html.length) {
    if (/\s/.test(html.charAt(at))) {
      at += 1;
      continue;
    }
    if (html.startsWith("<!--", at)) {
      at = endOfComment(html, at);
      if (at < 0) return found;
      continue;
    }
    if (html.startsWith("<!", at) || html.startsWith("<?", at)) {
      const close = html.indexOf(">", at);
      if (close < 0) return found;
      at = close + 1;
      continue;
    }
    // Text, an end tag such as `</head>`, or an element that belongs in the body: the head is over.
    const tag = html.charAt(at) === "<" ? readTag(html, at + 1) : undefined;
    if (!tag || !(EMPTY.has(tag.name) || RAW.has(tag.name))) return found;
    at = tag.end;
    if (tag.name === "meta" && tag.attributes.get("name")?.trim().toLowerCase() === name) {
      found.push((tag.attributes.get("content") ?? "").trim());
    }
    if (!RAW.has(tag.name)) continue;
    const close = new RegExp(`</${tag.name}(?=[\\s/>])`, "gi");
    close.lastIndex = at;
    const match = close.exec(html);
    if (!match) return found;
    // Here a browser can look for a later end of the script than this one.
    const content = html.slice(at, match.index);
    if (tag.name === "script" && content.includes("<!--") && /<script/i.test(content)) return found;
    const end = readTag(html, match.index + 2);
    if (!end) return found;
    at = end.end;
  }
  return found;
}
