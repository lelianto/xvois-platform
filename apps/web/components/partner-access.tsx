"use client";

import { type ReactNode, useCallback, useRef, useState } from "react";
import { PartnerConsent } from "@/components/partner-consent";
import type { PartnerRef } from "@/lib/agent/network";
import { contactPartner, type PartnerSite } from "@/lib/agent/partner";

export type ReadPartner = PartnerSite & { readAt: string };

interface Consent {
  partner: PartnerRef;
  answer: (allowed: boolean) => void;
}

export interface PartnerAccess {
  /** Asks the visitor, then reads the partner's files. A partner that was read already is not asked again. */
  reach: (ref: PartnerRef, allowedPeers: readonly string[], signal: AbortSignal) => Promise<ReadPartner>;
  known: () => ReadPartner[];
  /** The question to the visitor, while it is open. */
  question: ReactNode;
}

export function usePartnerAccess(): PartnerAccess {
  const read = useRef(new Map<string, ReadPartner>());
  const [consent, setConsent] = useState<Consent | null>(null);

  const reach = useCallback(async (ref: PartnerRef, allowedPeers: readonly string[], signal: AbortSignal) => {
    const known = read.current.get(ref.url);
    if (known) return known;
    const site = await contactPartner({
      ref,
      allowedPeers,
      signal,
      askVisitor: (partner) =>
        new Promise((resolve) => {
          const answer = (allowed: boolean) => {
            setConsent(null);
            resolve(allowed);
          };
          signal.addEventListener("abort", () => answer(false), { once: true });
          setConsent({ partner, answer });
        }),
    });
    const partner = { ...site, readAt: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) };
    read.current.set(ref.url, partner);
    return partner;
  }, []);
  const known = useCallback(() => [...read.current.values()], []);

  const question = consent ? <PartnerConsent partner={consent.partner} onAnswer={consent.answer} /> : null;
  return { reach, known, question };
}

export function PartnerPrices({ site }: { site: ReadPartner }) {
  return (
    <div data-testid="partner-prices" className="rounded-control border">
      <p className="border-b px-4 py-2 text-note text-muted">
        Published by <span className="font-medium text-ink">{site.ref.host}</span>, read at {site.readAt}
      </p>
      {site.offers.length > 0 ? (
        <ul className="divide-y">
          {site.offers.map((offer) => (
            <li key={offer.id} className="flex flex-wrap justify-between gap-x-4 px-4 py-2">
              <span className="font-medium">{offer.title}</span>
              <span>{offer.priceText}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-4 py-2">No valid offers right now.</p>
      )}
      {site.expired + site.invalid > 0 ? (
        <p className="border-t px-4 py-2 text-note text-muted">
          Left out: {site.expired} expired, {site.invalid} unreadable.
        </p>
      ) : null}
    </div>
  );
}
