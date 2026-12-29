import { buildQuoteCapability, isDirectlyPriced, type CapabilityDefinition, type Offer } from "@xvois/compiler";
import {
  capabilityFingerprint,
  ownerConfirmCapability,
  priceOffer,
  publishGate,
  verifyCapability,
  verifyOfferApproval,
  verifyPageApproval,
  type GateResult,
  type OfferApprovalEntry,
  type OwnerApproval,
  type PageApprovalEntry,
  type SitePage,
} from "@xvois/trust";

export interface ApprovedOffer {
  offer: Offer;
  capability: CapabilityDefinition;
  gate: GateResult;
}

/**
 * Applies a valid owner approval to one offer. The offer stays valid as long as the approval, and its quote
 * capability is published only after a test quote could be priced.
 */
async function publishApprovedOffer(
  source: Offer,
  approval: OwnerApproval,
  context: { siteUrl: string; now: string },
): Promise<ApprovedOffer> {
  const offer: Offer = { ...source, status: "owner_confirmed", ...(approval.expiresAt ? { validUntil: approval.expiresAt } : {}) };
  const candidate = buildQuoteCapability(offer);
  const confirmed = ownerConfirmCapability(
    candidate,
    {
      ...approval,
      capabilityId: candidate.id,
      capabilityVersion: candidate.version,
      capabilityFingerprint: capabilityFingerprint(candidate),
    },
    context,
  );
  if (!isDirectlyPriced(offer)) {
    return { offer, capability: confirmed, gate: { ok: false, reasons: ["The seller must set this price through a handler."] } };
  }
  const tested = await verifyCapability(
    confirmed,
    async () => {
      const quote = priceOffer({ offer, request: {}, approval, ...context });
      const { amount, currency } = quote.totals.total;
      return { passed: true, note: `Priced one unit at ${amount} ${currency} (${quote.priceBasis}).`, url: offer.source.url };
    },
    context.now,
  );
  const gate = publishGate(tested.capability);
  return { offer, capability: tested.capability, gate: tested.passed ? gate : { ok: false, reasons: [tested.note, ...gate.reasons] } };
}

export interface AppliedApprovals {
  /** All offers, with the approved ones confirmed. */
  offers: Offer[];
  approved: ApprovedOffer[];
  /** Approvals that still match their offer. */
  approvals: OfferApprovalEntry[];
  /** Approvals that no longer count, with the reason. */
  dropped: Array<{ offerId: string; reasons: string[] }>;
}

/** Applies stored approvals to freshly read offers. An approval whose offer changed or disappeared is dropped. */
export async function applyOfferApprovals(
  offers: readonly Offer[],
  entries: readonly OfferApprovalEntry[],
  context: { siteUrl: string; now: string },
): Promise<AppliedApprovals> {
  const byId = new Map(offers.map((offer) => [offer.id, offer]));
  const result: AppliedApprovals = { offers: [], approved: [], approvals: [], dropped: [] };
  for (const entry of entries) {
    const offer = byId.get(entry.offerId);
    const check = offer
      ? verifyOfferApproval(offer, entry.approval, context)
      : { valid: false, reasons: ["The site no longer has this offer."] };
    if (!offer || !check.valid) {
      result.dropped.push({ offerId: entry.offerId, reasons: check.reasons });
      continue;
    }
    const approved = await publishApprovedOffer(offer, entry.approval, context);
    byId.set(offer.id, approved.offer);
    result.approved.push(approved);
    result.approvals.push(entry);
  }
  result.offers = [...byId.values()];
  return result;
}

/** Keeps the page approvals whose page still reads exactly the same. */
export function keepPageApprovals(
  pages: readonly SitePage[],
  entries: readonly PageApprovalEntry[],
  options: { siteUrl: string; now: string },
): { kept: PageApprovalEntry[]; dropped: Array<{ url: string; reasons: string[] }> } {
  const byUrl = new Map(pages.map((page) => [page.url, page]));
  const kept: PageApprovalEntry[] = [];
  const dropped: Array<{ url: string; reasons: string[] }> = [];
  for (const entry of entries) {
    const page = byUrl.get(entry.url);
    const reasons = page ? verifyPageApproval(page, entry.approval, options).reasons : ["The site no longer has this page."];
    if (reasons.length === 0) kept.push(entry);
    else dropped.push({ url: entry.url, reasons });
  }
  return { kept, dropped };
}
