import { createHash } from "node:crypto";
import type { Offer } from "@xvois/compiler";
import { canonicalStringify } from "./consent.js";

/**
 * Hash of the commercial definition of an offer. Mutable and observed fields (status, evidence,
 * confidence, description, availability, observedAt, validUntil) are excluded so an owner approval
 * survives stock changes and verification bookkeeping. Any change to price, currency, billing unit,
 * tax, cancellation term, request shape, title, or source forces a new approval.
 */
export function offerFingerprint(offer: Offer): string {
  const stable = {
    id: offer.id,
    kind: offer.kind,
    title: offer.title,
    price: offer.price,
    cancellation: offer.terms.cancellation ?? null,
    requestSchema: offer.requestSchema,
    sourceUrl: offer.source.url,
    sourceKey: offer.source.sourceKey,
  };
  return createHash("sha256").update(canonicalStringify(stable), "utf8").digest("hex");
}
