"use client";

import { type FormEvent, Fragment, type ReactNode, useCallback, useId, useState } from "react";
import { Button, TEXT_LINK } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import type { DealRequest, SellerToolsOptions } from "@/lib/agent/seller-tools";
import { looksLikeContact } from "@/lib/deal-text";

type Answer = { contact: string } | null;

/** Asks before the agent sends anything to a seller. The contact is typed here, so the model never sees it. */
export function DealConsent({ request, onAnswer }: { request: DealRequest; onAnswer: (answer: Answer) => void }) {
  const { seller, offerId, quantity, payment, example } = request;
  const id = useId();
  const [contact, setContact] = useState("");
  const [error, setError] = useState<string | null>(null);
  /** Everything that is sent, besides the contact. */
  const rows = [
    ["Seller", seller],
    ["Offer", offerId],
    ["Quantity", quantity.toLocaleString("en-US")],
    ["Payment", payment === "yearly" ? "yearly, in advance" : "monthly"],
  ] as const;

  function send(event: FormEvent) {
    event.preventDefault();
    if (example) return onAnswer({ contact: "" });
    if (looksLikeContact(contact.trim())) return onAnswer({ contact: contact.trim() });
    setError("Enter an email address or a phone number.");
    document.getElementById(`${id}-contact`)?.focus();
  }

  return (
    <Modal
      title={example ? "Open the example deal?" : `Ask ${seller} for a deal?`}
      onClose={() => onAnswer(null)}
      actions={
        <>
          <Button variant="secondary" onClick={() => onAnswer(null)}>
            Not now
          </Button>
          <Button type="submit" form={`${id}-form`}>
            {example ? "Open example" : "Send request"}
          </Button>
        </>
      }
    >
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
        {rows.map(([name, value]) => (
          <Fragment key={name}>
            <dt>{name}</dt>
            <dd className="font-medium break-words text-ink">{value}</dd>
          </Fragment>
        ))}
      </dl>
      <p>This is not an order, and you agree to nothing.</p>
      <form id={`${id}-form`} noValidate onSubmit={send}>
        {example ? (
          <p>Nobody is behind this seller, so nothing is sent.</p>
        ) : (
          <Field
            id={`${id}-contact`}
            label="Email or phone"
            autoComplete="email"
            value={contact}
            error={error}
            help={
              <>
                {seller} gets this to answer you. The model does not see it. XVOIS deletes it after 90 days.{" "}
                <a href="/privacy" target="_blank" rel="noreferrer" className={TEXT_LINK}>
                  Privacy
                </a>
              </>
            }
            onChange={(event) => {
              setContact(event.target.value);
              setError(null);
            }}
          />
        )}
      </form>
    </Modal>
  );
}

export function useDealConsent(): Pick<SellerToolsOptions, "askVisitor"> & { question: ReactNode } {
  const [open, setOpen] = useState<{ request: DealRequest; answer: (answer: Answer) => void } | null>(null);
  const askVisitor = useCallback(
    (request: DealRequest) =>
      new Promise<Answer>((resolve) => {
        const answer = (given: Answer) => {
          setOpen(null);
          resolve(given);
        };
        setOpen({ request, answer });
      }),
    [],
  );
  return { askVisitor, question: open ? <DealConsent request={open.request} onAnswer={open.answer} /> : null };
}
