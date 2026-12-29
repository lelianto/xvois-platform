"use client";

import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import type { PartnerRef } from "@/lib/agent/network";

/** Asks before each contact with another site. Escape, or closing it any other way, means no. */
export function PartnerConsent({ partner, onAnswer }: { partner: PartnerRef; onAnswer: (allowed: boolean) => void }) {
  return (
    <Modal
      title={`Contact ${partner.host}?`}
      onClose={() => onAnswer(false)}
      actions={
        <>
          <Button variant="secondary" onClick={() => onAnswer(false)}>
            Not now
          </Button>
          <Button onClick={() => onAnswer(true)}>Allow once</Button>
        </>
      }
    >
      <p>
        To read {partner.label}&apos;s public agent files and prices, your browser will send requests to{" "}
        <strong className="break-words text-ink">{partner.origin}</strong>.
      </p>
      <p>{partner.label} will see your IP address, as with any site you visit. Your key and your question are not sent.</p>
    </Modal>
  );
}
