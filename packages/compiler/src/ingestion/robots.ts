import { safeFetchHtml, type SafeFetchOptions } from "./fetch.js";

export interface RobotsPolicy {
  present: boolean;
  disallowed: string[];
  allowed: string[];
  sitemaps: string[];
  isAllowed(url: string): boolean;
}

const ALLOW_ALL: RobotsPolicy = {
  present: false,
  disallowed: [],
  allowed: [],
  sitemaps: [],
  isAllowed: () => true,
};

interface Rule {
  allow: boolean;
  /** The texts between the stars. */
  parts: string[];
  /** The rule ends with `$`, so the address must end there too. */
  toEnd: boolean;
  length: number;
}

/** One spelling for letters outside ASCII, so `/café` and `/caf%c3%a9` are the same path. */
const spell = (path: string): string =>
  path.replace(/[^ -~]+/gu, encodeURIComponent).replace(/%[0-9a-f]{2}/gi, (code) => code.toUpperCase());

function readRule(allow: boolean, raw: string): Rule {
  const text = spell(raw);
  const toEnd = text.endsWith("$");
  return { allow, parts: (toEnd ? text.slice(0, -1) : text).split("*"), toEnd, length: text.length };
}

/** Compares texts and builds no regular expression, because a website could write one that never ends. */
function matches({ parts, toEnd }: Rule, path: string): boolean {
  const [first = "", ...rest] = parts;
  if (!path.startsWith(first)) return false;
  let position = first.length;
  const last = toEnd ? rest.pop() : undefined;
  for (const part of rest) {
    const found = path.indexOf(part, position);
    if (found < 0) return false;
    position = found + part.length;
  }
  if (!toEnd) return true;
  return last === undefined ? position === path.length : path.length - last.length >= position && path.endsWith(last);
}

/**
 * Parses robots.txt as RFC 9309 describes it. Rules for XVOIS replace the rules for `*`. The longest rule that matches
 * counts, and an allow wins when two are equally long. A missing file means allow all.
 */
export function createRobotsPolicy(rawText?: string): RobotsPolicy {
  if (!rawText) return { ...ALLOW_ALL, isAllowed: () => true };

  const own: Array<[allow: boolean, path: string]> = [];
  const general: typeof own = [];
  const sitemaps: string[] = [];
  let agents: string[] = [];
  let namesOwn = false;
  let inRules = false;
  const isOwn = (agent: string) => agent.includes("xvois");

  for (const rawLine of rawText.split(/\r\n|\r|\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (key === "user-agent") {
      if (inRules) agents = [];
      inRules = false;
      agents.push(value.toLowerCase());
      if (isOwn(value.toLowerCase())) namesOwn = true;
    } else if (key === "sitemap") {
      if (value) sitemaps.push(value);
    } else if (key === "allow" || key === "disallow") {
      inRules = true;
      if (!value) continue;
      if (agents.some(isOwn)) own.push([key === "allow", value]);
      if (agents.includes("*")) general.push([key === "allow", value]);
    }
  }

  // A group for XVOIS counts even when it holds no rule: an empty `Disallow:` allows everything.
  const counting = namesOwn ? own : general;
  const rules = counting.map(([allow, path]) => readRule(allow, path));

  return {
    present: true,
    disallowed: counting.filter(([allow]) => !allow).map(([, path]) => path),
    allowed: counting.filter(([allow]) => allow).map(([, path]) => path),
    sitemaps,
    isAllowed(rawUrl: string): boolean {
      let path: string;
      try {
        const parsed = new URL(rawUrl);
        path = spell(`${parsed.pathname}${parsed.search}`);
      } catch {
        return false;
      }
      let best: Rule | undefined;
      for (const rule of rules) {
        const wins = !best || rule.length > best.length || (rule.length === best.length && rule.allow);
        if (wins && matches(rule, path)) best = rule;
      }
      return best?.allow ?? true;
    },
  };
}

/** Fetches /robots.txt. Any network, size, or type failure is treated as "no robots file". */
export async function fetchRobotsPolicy(origin: string, options: SafeFetchOptions = {}): Promise<RobotsPolicy> {
  try {
    const page = await safeFetchHtml(`${origin}/robots.txt`, {
      ...options,
      allowedContentTypes: ["text/plain"],
      maxBytes: 200_000,
      maxRedirects: 2,
    });
    return createRobotsPolicy(page.body);
  } catch {
    return createRobotsPolicy(undefined);
  }
}
