import type { Offer } from "@xvois/compiler";
import { offerFingerprint } from "@xvois/trust";

const WARN_BEFORE_MS = 5 * 86_400_000;

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** Compares the prices XVOIS signs, and what it says about them, with the seller's site now. Returns one sentence per problem. */
export function comparePrices(input: { published: readonly Offer[]; current: readonly Offer[]; now: number }): string[] {
  const { published, current, now } = input;
  const problems: string[] = [];
  const live = new Map(current.map((offer) => [offer.id, offer]));
  for (const offer of published) {
    const found = live.get(offer.id);
    if (!found) problems.push(`${offer.id} is no longer on the seller's site.`);
    else if (offerFingerprint(found) !== offerFingerprint(offer)) problems.push(`${offer.id} changed on the seller's site.`);
    else if (oneLine(found.description) !== oneLine(offer.description)) {
      problems.push(`The description of ${offer.id} changed on the seller's site.`);
    }
  }
  const known = new Set(published.map((offer) => offer.id));
  for (const offer of current) if (!known.has(offer.id)) problems.push(`${offer.id} is new and not published yet.`);
  const first = Math.min(...published.map((offer) => Date.parse(offer.validUntil)));
  if (first - now < WARN_BEFORE_MS) problems.push(`The published prices expire on ${new Date(first).toISOString()}.`);
  return problems;
}
