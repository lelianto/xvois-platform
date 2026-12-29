import { getDomain } from "tldts";
import { headMetaValues } from "./head-tags.js";
import { guardedRequest, isLoopbackHostname, nodeBuiltin, XvoisError, type FetchLike, type UrlPolicyOptions } from "@xvois/shared";

export const DOMAIN_VERIFICATION_PATH = "/.well-known/xvois-domain-verification.txt";
export const DOMAIN_VERIFICATION_PREFIX = "xvois-domain-verification=";
export const DNS_VERIFICATION_LABEL = "_xvois-challenge";
export const DNS_VERIFICATION_PREFIX = "xvois-verification=";

/** The name of the tag in the head of the home page. */
export const META_VERIFICATION_NAME = "xvois-domain-verification";

const MAX_VERIFICATION_FILE_BYTES = 8_192;
const MAX_HOME_PAGE_BYTES = 2_000_000;
const MAX_HOME_PAGE_MOVES = 3;

export interface FetchedText {
  status: number;
  text: string;
  /** Where a redirect leads. Nobody follows it without looking at it first. */
  location?: string;
}
export type FetchText = (url: string) => Promise<FetchedText>;

export interface VerifiableSite {
  /** The exact host of the site, for example `www.shop.example`. A file proves this name only. */
  host: string;
  /** The name that is claimed: the host, but a site on `www.` belongs to the domain without it. */
  domain: string;
  /** Where the verification file must be. Always https on the standard port, except for loopback in development. */
  origin: string;
}

/** Refuses addresses for which a proof would say nothing about the owner of the name. */
/** The part of a host that one owner registers: `shop.co.id` for `www.shop.co.id`. Undefined for a shared or local name. */
export const registrableDomain = (host: string): string | undefined => getDomain(host, { allowPrivateDomains: true }) ?? undefined;

export function parseVerifiableSite(siteUrl: string, options: { allowLoopback?: boolean } = {}): VerifiableSite {
  const invalid = (message: string) => new XvoisError("INVALID_URL", message);
  if (!URL.canParse(siteUrl)) throw invalid(`Not a valid URL: ${siteUrl}`);
  const url = new URL(siteUrl);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw invalid(`Site URL must use http or https: ${url.protocol}`);
  const host = url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (isLoopbackHostname(host) && options.allowLoopback) return { host, domain: host, origin: url.origin };
  if (url.username || url.password) throw invalid("A site address cannot hold a user name or password.");
  // Another port can belong to another person on the same server.
  if (url.port) throw invalid(`Leave out the port: ${url.host}. A domain is verified on its standard address.`);
  if (nodeBuiltin("node:net").isIP(host) !== 0 || isLoopbackHostname(host)) throw invalid(`${host} is not a domain name.`);
  const registrable = registrableDomain(host);
  if (!registrable) throw invalid(`${host} is shared by many owners, so nobody can verify it. Use your own domain.`);
  return { host, domain: host === `www.${registrable}` ? registrable : host, origin: `https://${host}` };
}

/** Reads a verification file through the guarded client. A redirect is returned, so it never proves ownership. */
export function createGuardedFetchText(options: UrlPolicyOptions = {}): FetchText {
  return async (url) => {
    let status = 0;
    try {
      const response = await guardedRequest(url, {
        ...options,
        maxBytes: MAX_VERIFICATION_FILE_BYTES,
        timeoutMs: 10_000,
        checkResponse: (head) => {
          status = head.status;
        },
      });
      return { status: response.status, text: response.text() };
    } catch (error) {
      // Many sites answer every unknown address with a full page. That is an answer without the token, not an outage.
      if (error instanceof XvoisError && error.code === "RESPONSE_TOO_LARGE") return { status, text: "" };
      throw error;
    }
  };
}

/** Reads the home page of a website through the guarded client. A page that is too large is an error, not a page without a tag. */
export function createGuardedFetchPage(options: UrlPolicyOptions = {}): FetchText {
  return async (url) => {
    const response = await guardedRequest(url, {
      ...options,
      headers: { accept: "text/html,application/xhtml+xml;q=0.9" },
      maxBytes: MAX_HOME_PAGE_BYTES,
      timeoutMs: 10_000,
    });
    const location = response.headers.get("location");
    return { status: response.status, text: response.text(), ...(location ? { location } : {}) };
  };
}

export interface TxtAnswers {
  /** Values that every service returned. Only these can prove something. */
  agreed: string[];
  /** Values that at least one service returned. A value that is not here is gone. */
  seen: string[];
}

/** Throws `FETCH_FAILED` when any service gives no clear answer, so an outage never looks like a missing record. */
export type TxtLookup = (name: string) => Promise<TxtAnswers>;

/** Both check DNSSEC and answer SERVFAIL when it is broken. They are run by different companies. */
const DNS_SERVICES = ["https://dns.google/resolve", "https://cloudflare-dns.com/dns-query"];
const TXT = 16;

/** Google returns the bare text and Cloudflare returns quoted pieces. */
function txtValue(data: string): string {
  const pieces = data.match(/"(?:[^"\\]|\\.)*"/g);
  if (!data.startsWith('"') || !pieces) return data.trim();
  return pieces
    .map((piece) => piece.slice(1, -1).replace(/\\(.)/g, "$1"))
    .join("")
    .trim();
}

async function askService(service: string, name: string, fetchImpl?: FetchLike): Promise<string[]> {
  const failed = (reason: string) => new XvoisError("FETCH_FAILED", `DNS lookup of ${name} failed: ${reason}`);
  const response = await guardedRequest(`${service}?name=${encodeURIComponent(name)}&type=TXT`, {
    headers: { accept: "application/dns-json" },
    timeoutMs: 8_000,
    maxBytes: 200_000,
    ...(fetchImpl ? { fetchImpl } : {}),
  });
  if (response.status !== 200) throw failed(`the DNS service returned HTTP ${response.status}.`);
  let answer: { Status?: unknown; TC?: unknown; Answer?: unknown };
  try {
    answer = JSON.parse(response.text()) as typeof answer;
  } catch {
    throw failed("the DNS service sent an unreadable answer.");
  }
  // 0 is an answer and 3 means that the name does not exist. Anything else, such as broken DNSSEC, proves nothing.
  if ((answer.Status !== 0 && answer.Status !== 3) || answer.TC === true) throw failed("the answer could not be trusted. Check DNSSEC.");
  const records = (Array.isArray(answer.Answer) ? answer.Answer : []) as Array<{ type?: unknown; data?: unknown }>;
  return records.flatMap(({ type, data }) => (type === TXT && typeof data === "string" ? [txtValue(data)] : []));
}

/** Asks two independent DNS services over HTTPS, so one false answer is not enough. */
export function createTxtLookup(options: { fetchImpl?: FetchLike } = {}): TxtLookup {
  return async (name) => {
    const answers = await Promise.all(DNS_SERVICES.map((service) => askService(service, name, options.fetchImpl)));
    const seen = [...new Set(answers.flat())];
    return { seen, agreed: seen.filter((value) => answers.every((values) => values.includes(value))) };
  };
}

export type ProofProblem =
  | "DNS_NOT_FOUND"
  | "DNS_WRONG_NAME"
  | "DNS_WRONG_VALUE"
  | "DNS_NOT_EVERYWHERE"
  | "DNS_UNAVAILABLE"
  | "FILE_NOT_FOUND"
  | "FILE_REDIRECTED"
  | "FILE_WRONG_CONTENT"
  | "TAG_NOT_FOUND"
  | "TAG_WRONG_VALUE"
  | "TAG_OUTSIDE_HEAD"
  | "PAGE_REDIRECTED"
  | "SITE_UNAVAILABLE";

/** `unknown` is an outage or a half-spread change. It never proves ownership, and never ends it. */
export type ProofResult = { state: "present" } | { state: "absent" | "unknown"; problem: ProofProblem; message: string };

export async function checkDnsProof(domain: string, token: string, lookup: TxtLookup): Promise<ProofResult> {
  const name = `${DNS_VERIFICATION_LABEL}.${domain}`;
  const expected = `${DNS_VERIFICATION_PREFIX}${token}`;
  let answers: TxtAnswers;
  try {
    answers = await lookup(name);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown error";
    return { state: "unknown", problem: "DNS_UNAVAILABLE", message: `The DNS of ${domain} could not be read. ${reason}` };
  }
  if (answers.agreed.includes(expected)) return { state: "present" };
  if (answers.seen.includes(expected)) {
    return {
      state: "unknown",
      problem: "DNS_NOT_EVERYWHERE",
      message: "The record is visible in one place but not everywhere yet. Try again in a few minutes.",
    };
  }
  if (answers.seen.some((value) => value.startsWith(DNS_VERIFICATION_PREFIX))) {
    return {
      state: "absent",
      problem: "DNS_WRONG_VALUE",
      message: `The record ${name} exists, but its value is different. Copy it again.`,
    };
  }
  // Two common mistakes: a DNS panel that adds the domain by itself, and a record on the domain without the label.
  for (const wrong of [`${name}.${domain}`, domain]) {
    const found = await lookup(wrong).catch(() => undefined);
    if (found?.seen.includes(expected)) {
      return {
        state: "absent",
        problem: "DNS_WRONG_NAME",
        message: `The record is at ${wrong}. It must be at ${name}. Most DNS panels need only ${DNS_VERIFICATION_LABEL} as the name.`,
      };
    }
  }
  return { state: "absent", problem: "DNS_NOT_FOUND", message: `No record at ${name} yet. A DNS change can take a while to show.` };
}

/**
 * Looks for the tag in the head of the home page, and nowhere else. A home page may move to another address of the same website,
 * such as `/en`, but never to another host: that one can belong to somebody else.
 */
export async function checkTagProof(origin: string, token: string, fetchPage: FetchText): Promise<ProofResult> {
  let url = new URL("/", origin);
  for (let moves = 0; moves <= MAX_HOME_PAGE_MOVES; moves += 1) {
    let page: FetchedText;
    try {
      page = await fetchPage(url.href);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "unknown error";
      return { state: "unknown", problem: "SITE_UNAVAILABLE", message: `The page ${url.href} could not be read. ${reason}` };
    }
    const { status, text, location } = page;
    if (status >= 300 && status < 400) {
      const next = location && URL.canParse(location, url.href) ? new URL(location, url) : undefined;
      if (next?.origin !== url.origin || next.username || next.password) {
        const message = `${url.href} sends visitors to another website. Use the address where your website really is, or use DNS.`;
        return { state: "absent", problem: "PAGE_REDIRECTED", message };
      }
      url = next;
      continue;
    }
    if (status === 404 || status === 410) {
      return { state: "absent", problem: "TAG_NOT_FOUND", message: `There is no page at ${url.href} (HTTP ${status}).` };
    }
    if (status !== 200) {
      return { state: "unknown", problem: "SITE_UNAVAILABLE", message: `The page ${url.href} returned HTTP ${status}.` };
    }
    // One tag per account, so a new owner can add a tag before the old one is removed.
    const values = headMetaValues(text, META_VERIFICATION_NAME);
    if (values.includes(token)) return { state: "present" };
    if (text.includes(token)) {
      return { state: "absent", problem: "TAG_OUTSIDE_HEAD", message: `The line is on ${url.href}, but not in its head.` };
    }
    if (values.length > 0) {
      return { state: "absent", problem: "TAG_WRONG_VALUE", message: `The head of ${url.href} has a line with a different value.` };
    }
    return { state: "absent", problem: "TAG_NOT_FOUND", message: `The head of ${url.href} does not have the line yet.` };
  }
  return { state: "unknown", problem: "SITE_UNAVAILABLE", message: `${url.origin} sends visitors around in a circle.` };
}

export async function checkFileProof(origin: string, token: string, fetchText: FetchText): Promise<ProofResult> {
  const url = `${origin}${DOMAIN_VERIFICATION_PATH}`;
  let response: { status: number; text: string };
  try {
    response = await fetchText(url);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown error";
    return { state: "unknown", problem: "SITE_UNAVAILABLE", message: `The file at ${url} could not be read. ${reason}` };
  }
  const { status, text } = response;
  // One line per account, so a new owner can add a line before the old one is removed.
  if (status === 200) {
    const lines = text.split(/\r?\n/).map((line) => line.trim());
    if (lines.includes(`${DOMAIN_VERIFICATION_PREFIX}${token}`)) return { state: "present" };
    return { state: "absent", problem: "FILE_WRONG_CONTENT", message: `The file at ${url} does not contain the expected token.` };
  }
  if (status >= 300 && status < 400) {
    const message = `${url} sends visitors to another address. Put the file at this exact address, or use DNS.`;
    return { state: "absent", problem: "FILE_REDIRECTED", message };
  }
  if (status === 404 || status === 410) {
    return { state: "absent", problem: "FILE_NOT_FOUND", message: `There is no file at ${url} (HTTP ${status}).` };
  }
  return { state: "unknown", problem: "SITE_UNAVAILABLE", message: `The file at ${url} returned HTTP ${status}.` };
}
