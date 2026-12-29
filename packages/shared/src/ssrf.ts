import { XvoisError } from "./errors.js";
import { nodeBuiltin } from "./node-builtin.js";

export type DnsResolver = (hostname: string) => Promise<string[]>;

export interface UrlPolicyOptions {
  /** Only for local development and tests. Never enable in production. */
  allowLoopback?: boolean;
  /** Injectable DNS resolver for tests. Defaults to system lookup. */
  resolver?: DnsResolver;
}

function isIP(host: string): number {
  return nodeBuiltin("node:net").isIP(host);
}

function ipv4ToInt(ip: string): number | undefined {
  const parts = ip.split(".");
  if (parts.length !== 4) return undefined;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return undefined;
    const byte = Number(part);
    if (byte > 255) return undefined;
    value = value * 256 + byte;
  }
  return value;
}

function inCidr(ip: number, base: string, bits: number): boolean {
  const baseInt = ipv4ToInt(base);
  if (baseInt === undefined) return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ip & mask) >>> 0 === (baseInt & mask) >>> 0;
}

const BLOCKED_IPV4_RANGES: ReadonlyArray<[string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

function isBlockedIpv4(ip: string): boolean {
  const value = ipv4ToInt(ip);
  if (value === undefined) return true;
  return BLOCKED_IPV4_RANGES.some(([base, bits]) => inCidr(value, base, bits));
}

function isLoopbackIpv4(ip: string): boolean {
  const value = ipv4ToInt(ip);
  return value !== undefined && inCidr(value, "127.0.0.0", 8);
}

function expandIpv6(ip: string): string[] | undefined {
  // Handle IPv4-mapped suffix such as ::ffff:127.0.0.1
  let address = ip.toLowerCase();
  const lastColon = address.lastIndexOf(":");
  const tail = address.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = ipv4ToInt(tail);
    if (v4 === undefined) return undefined;
    const high = Math.floor(v4 / 65536).toString(16);
    const low = (v4 % 65536).toString(16);
    address = `${address.slice(0, lastColon + 1)}${high}:${low}`;
  }

  const halves = address.split("::");
  if (halves.length > 2) return undefined;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 2 && missing < 0) return undefined;
  const groups = halves.length === 2 ? [...head, ...Array<string>(missing).fill("0"), ...rest] : head;
  if (groups.length !== 8) return undefined;
  return groups.map((group) => group.padStart(4, "0"));
}

/** Ranges inside 2000::/3 that are not ordinary public hosts: [first group, second group, prefix bits up to 32]. */
const BLOCKED_GLOBAL_IPV6_RANGES: ReadonlyArray<[number, number, number]> = [
  [0x2001, 0x0000, 23], // IETF protocol assignments: Teredo, benchmarking, ORCHID
  [0x2001, 0x0db8, 32], // documentation
  [0x2002, 0x0000, 16], // 6to4, carries an IPv4 address
  [0x3fff, 0x0000, 20], // documentation
];

/**
 * Only global unicast (2000::/3) is accepted. Everything else is refused, which covers unique local, link local,
 * multicast, and every form that carries an IPv4 address: mapped, compatible, translated, and NAT64.
 */
function classifyIpv6(ip: string): "loopback" | "global" | "blocked" {
  if (ip.includes("%")) return "blocked"; // a zone only makes sense for local addresses
  const groups = expandIpv6(ip)?.map((group) => parseInt(group, 16));
  if (!groups) return "blocked";
  if (groups.every((group, index) => group === (index === 7 ? 1 : 0))) return "loopback";
  const first = groups[0] ?? 0;
  if (first >> 13 !== 0b001) return "blocked";
  const top = first * 65536 + (groups[1] ?? 0);
  const reserved = BLOCKED_GLOBAL_IPV6_RANGES.some(([high, low, bits]) => {
    const size = 2 ** (32 - bits);
    return Math.floor(top / size) === Math.floor((high * 65536 + low) / size);
  });
  return reserved ? "blocked" : "global";
}

/** Returns true when the IP address must not be contacted. */
export function isBlockedIp(ip: string, options: UrlPolicyOptions = {}): boolean {
  const family = isIP(ip);
  if (family === 4) {
    if (isLoopbackIpv4(ip)) return !options.allowLoopback;
    return isBlockedIpv4(ip);
  }
  if (family === 6) {
    const kind = classifyIpv6(ip);
    return kind === "loopback" ? !options.allowLoopback : kind === "blocked";
  }
  return true;
}

export function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host.endsWith(".localhost") || host === "::1" || (isIP(host) === 4 && isLoopbackIpv4(host));
}

const defaultResolver: DnsResolver = async (hostname) => {
  const records = await nodeBuiltin("node:dns/promises").lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
};

export interface ResolvedAllowedUrl {
  url: URL;
  addresses: string[];
}

/**
 * Validates a URL and returns the addresses that passed policy checks so callers can pin
 * the network connection instead of performing a second DNS lookup.
 */
export async function resolveAllowedUrl(
  rawUrl: string,
  options: UrlPolicyOptions = {},
  resolver: DnsResolver = options.resolver ?? defaultResolver,
): Promise<ResolvedAllowedUrl> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new XvoisError("INVALID_URL", `Not a valid URL: ${rawUrl}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new XvoisError("BLOCKED_URL", `Only http and https URLs are allowed: ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new XvoisError("BLOCKED_URL", "URLs with embedded credentials are not allowed");
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (isLoopbackHostname(host)) {
    if (!options.allowLoopback) throw new XvoisError("BLOCKED_URL", `Loopback host is blocked: ${url.hostname}`);
    let addresses: string[];
    if (isIP(host) !== 0) {
      addresses = [host];
    } else {
      try {
        addresses = await resolver(host);
      } catch {
        addresses = [];
      }
      if (addresses.length === 0) addresses = ["127.0.0.1"];
    }
    for (const address of addresses) {
      if (isBlockedIp(address, { ...options, allowLoopback: true })) {
        throw new XvoisError("BLOCKED_URL", `Host ${host} resolves to a blocked address`, { address });
      }
    }
    return { url, addresses };
  }
  if (isIP(host) !== 0) {
    if (isBlockedIp(host, options)) throw new XvoisError("BLOCKED_URL", `Blocked IP address: ${host}`);
    return { url, addresses: [host] };
  }

  let addresses: string[];
  try {
    addresses = await resolver(host);
  } catch {
    throw new XvoisError("FETCH_FAILED", `DNS lookup failed for ${host}`);
  }
  if (addresses.length === 0) throw new XvoisError("FETCH_FAILED", `DNS lookup returned no addresses for ${host}`);
  for (const address of addresses) {
    if (isBlockedIp(address, options)) {
      throw new XvoisError("BLOCKED_URL", `Host ${host} resolves to a blocked address`, { address });
    }
  }
  return { url, addresses };
}

/**
 * Validates a URL before every fetch (initial request, redirects, page links).
 * Blocks non-HTTP(S) schemes, loopback, private, link-local, metadata and reserved ranges.
 */
export async function assertUrlAllowed(
  rawUrl: string,
  options: UrlPolicyOptions = {},
  resolver: DnsResolver = options.resolver ?? defaultResolver,
): Promise<URL> {
  return (await resolveAllowedUrl(rawUrl, options, resolver)).url;
}
