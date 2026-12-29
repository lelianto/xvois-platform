"use client";

import type { DealEstimate, DealOffer, DealTerms } from "@xvois/onboarding/contract";
import { useRouter } from "next/navigation";
import { type FormEvent, useRef, useState } from "react";
import { TermsForm } from "@/components/deals/terms-form";
import { messageOf, Problem } from "@/components/sites/parts";
import { Button, TEXT_LINK } from "@/components/ui/button";
import { Choices } from "@/components/ui/choices";
import { Field } from "@/components/ui/field";
import { Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { betterText, looksLikeContact, percentText, perUnitText, periodLabel } from "@/lib/deal-text";
import { askPrice, dealPath, openDeal } from "@/lib/deals-client";
import { formatMoney } from "@/lib/quote-check";
import { plainText } from "@/lib/sites-client";

/** First the price, then who asks. Nothing is stored before the buyer sends the request. */
export function PriceRequest({ domain, seller, offers }: { domain: string; seller: string; offers: readonly DealOffer[] }) {
  const router = useRouter();
  const [offerId, setOfferId] = useState(offers[0]?.offerId ?? "");
  const [shown, setShown] = useState<{ terms: DealTerms; estimate: DealEstimate } | null>(null);
  /** The form starts again from terms that the buyer took from a suggestion. */
  const [start, setStart] = useState<{ terms?: DealTerms; times: number }>({ times: 0 });
  const [busy, setBusy] = useState<"price" | "send" | null>(null);
  const [problem, setProblem] = useState<unknown>(null);
  const [contact, setContact] = useState("");
  const [contactError, setContactError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  /** A price that comes back after the terms changed is dropped. */
  const turn = useRef(0);
  const offer = offers.find((item) => item.offerId === offerId);
  if (!offer) return null;

  function forget() {
    turn.current += 1;
    setShown(null);
    setProblem(null);
    setBusy(null);
  }

  async function show(terms: DealTerms) {
    forget();
    const mine = turn.current;
    setBusy("price");
    try {
      const estimate = await askPrice({ domain, offerId, terms });
      if (mine === turn.current) setShown({ terms, estimate });
    } catch (error) {
      if (mine === turn.current) setProblem(error);
    } finally {
      if (mine === turn.current) setBusy(null);
    }
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    if (busy || !shown) return;
    if (!looksLikeContact(contact.trim())) {
      setContactError("Enter an email address or a phone number.");
      document.getElementById("deal-contact")?.focus();
      return;
    }
    setBusy("send");
    setProblem(null);
    try {
      const { token } = await openDeal({
        domain,
        offerId,
        terms: shown.terms,
        contact: contact.trim(),
        ...(name.trim() ? { name: name.trim() } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      router.push(dealPath(token));
    } catch (error) {
      setProblem(error);
      setBusy(null);
    }
  }

  const { unit, monthly } = offer;
  const price = shown?.estimate.price;
  return (
    <div className="space-y-6">
      {offers.length > 1 ? (
        <Choices
          legend="What do you need?"
          name="deal-offer"
          value={offerId}
          options={offers.map((item) => ({ value: item.offerId, label: plainText(item.title) }))}
          onChange={(value) => {
            forget();
            setStart((now) => ({ times: now.times + 1 }));
            setOfferId(value);
          }}
        />
      ) : (
        <p className="font-medium break-words">{plainText(offer.title)}</p>
      )}
      <TermsForm
        key={`${offerId} ${start.times}`}
        id="deal"
        unit={unit}
        yearly={offer.yearly}
        start={start.terms}
        label="See the price"
        busyLabel="Working out the price"
        busy={busy === "price"}
        variant={shown ? "secondary" : "default"}
        onEdit={forget}
        onSubmit={(terms) => void show(terms)}
      />
      {shown ? (
        <div className="border-t pt-6">
          {price ? (
            <div role="status">
              <p className="display text-figure">{formatMoney(price.total)}</p>
              <p className="mt-2 text-muted">
                {periodLabel(price, monthly)}. {perUnitText(price.perUnit, unit, monthly)}
                {price.discountBps > 0 ? `, ${percentText(price.discountBps)} off` : ""}.
              </p>
              {price.open.length > 0 ? (
                <p className="mt-2 text-note text-muted">The final total can change. {price.open.join(" ")}</p>
              ) : null}
            </div>
          ) : (
            <p role="status">{seller} has to price this quantity. Send the request, and the answer comes to the page you get next.</p>
          )}
          {shown.estimate.better.length > 0 ? (
            <div className="mt-6">
              <p className="font-medium">A lower price for each {unit}</p>
              <div className="mt-2 flex flex-col items-start gap-2">
                {shown.estimate.better.map((better) => (
                  <Button
                    key={`${better.quantity} ${better.payment}`}
                    variant="secondary"
                    size="sm"
                    className="h-auto min-h-11 py-2 text-left whitespace-normal"
                    onClick={() => {
                      const terms = { quantity: better.quantity, payment: better.payment };
                      setStart((now) => ({ terms, times: now.times + 1 }));
                      void show(terms);
                    }}
                  >
                    {betterText(shown.terms, better, unit, monthly)}
                  </Button>
                ))}
              </div>
            </div>
          ) : null}
          <form noValidate onSubmit={(event) => void send(event)} className="mt-8 max-w-measure space-y-4">
            <Field
              id="deal-contact"
              label="Email or phone"
              autoComplete="email"
              value={contact}
              error={contactError}
              help={
                <>
                  {seller} gets this to answer you. XVOIS deletes it after 90 days.{" "}
                  <a href="/privacy" target="_blank" rel="noreferrer" className={TEXT_LINK}>
                    Privacy
                  </a>
                </>
              }
              onChange={(event) => {
                setContact(event.target.value);
                setContactError(null);
              }}
            />
            <Field
              id="deal-name"
              label="Your name or company (optional)"
              autoComplete="organization"
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            <div>
              <Label htmlFor="deal-note">What should the seller know? (optional)</Label>
              <Textarea
                id="deal-note"
                rows={3}
                maxLength={1000}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                className="mt-2"
              />
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <Button type="submit" aria-disabled={busy !== null}>
                {busy === "send" ? "Sending" : "Send the request"}
              </Button>
              <p className="text-note text-muted">This is not an order.</p>
            </div>
          </form>
        </div>
      ) : null}
      {problem ? <Problem>{messageOf(problem)}</Problem> : null}
    </div>
  );
}
