import { parseVerifiableSite, type VerifiableSite } from "@xvois/trust";

/** Scripts with letters that look like letters of another one. */
const LOOKALIKE_SCRIPTS = [
  /\p{Script=Latin}/u,
  /\p{Script=Cyrillic}/u,
  /\p{Script=Greek}/u,
  /\p{Script=Armenian}/u,
  /\p{Script=Cherokee}/u,
  /\p{Script=Coptic}/u,
];

/** True when one word mixes such scripts. Japanese next to Latin is normal, a Cyrillic letter in a Latin word is not. */
export function hasMixedScripts(text: string): boolean {
  return text.split(/[^\p{L}\p{M}]+/u).some((word) => LOOKALIKE_SCRIPTS.filter((script) => script.test(word)).length > 1);
}

/** Such a name can imitate another one, so a person looks at it before the agent goes live. */
export const isLookalikeDomain = (domain: string): boolean => /(?:^|\.)xn--/i.test(domain) || hasMixedScripts(domain);

/** Finds the brand in a page title: the part that matches the domain, or else the first part. */
export function shortName(title: string | undefined, domain: string): string {
  const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const parts = (title ?? "").split(/\s+[|–—-]\s+|:\s/).map((part) => part.trim());
  const labels = domain.split(".").map(plain);
  return (parts.find((part) => labels.includes(plain(part))) ?? parts[0])?.slice(0, 80) || domain;
}

/** Reads what a person or a route calls a site. Undefined when it cannot be the name of one. */
export function readDomain(input: string, options: { allowLoopback?: boolean } = {}): VerifiableSite | undefined {
  const text = input.trim();
  if (text === "" || text.length > 253 || /[\s/?#@:\\]/.test(text)) return undefined;
  try {
    return parseVerifiableSite(`https://${text}`, options);
  } catch {
    return undefined;
  }
}
