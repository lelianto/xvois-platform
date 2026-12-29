"use client";

import type { DealTerms } from "@xvois/onboarding/contract";
import { type FormEvent, useRef, useState } from "react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { Choices } from "@/components/ui/choices";
import { Field } from "@/components/ui/field";
import { parseQuantity } from "@/lib/deal-text";

/** How many, and how it is paid. These two decide the price. */
export function TermsForm(props: {
  id: string;
  unit: string;
  yearly: boolean;
  start?: DealTerms;
  label: string;
  busyLabel: string;
  busy: boolean;
  variant?: ButtonProps["variant"];
  /** The terms are not the ones of the shown price any more. */
  onEdit?: () => void;
  onSubmit: (terms: DealTerms) => void;
}) {
  const { id, unit, start } = props;
  const [quantity, setQuantity] = useState(start ? String(start.quantity) : "");
  const [payment, setPayment] = useState<DealTerms["payment"]>(start?.payment ?? "monthly");
  const [error, setError] = useState<string | null>(null);
  const form = useRef<HTMLFormElement>(null);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (props.busy) return;
    const count = parseQuantity(quantity);
    if (!count) {
      setError("Enter a whole number, for example 40.");
      form.current?.querySelector("input")?.focus();
      return;
    }
    props.onSubmit({ quantity: count, payment });
  }

  return (
    <form ref={form} noValidate onSubmit={submit} className="max-w-measure space-y-6">
      <Field
        id={`${id}-quantity`}
        label={`Quantity (${unit})`}
        inputMode="numeric"
        autoComplete="off"
        value={quantity}
        error={error}
        onChange={(event) => {
          setQuantity(event.target.value);
          setError(null);
          props.onEdit?.();
        }}
      />
      {props.yearly ? (
        <Choices
          legend="How do you want to pay?"
          name={`${id}-payment`}
          value={payment}
          options={[
            { value: "monthly", label: "Every month" },
            { value: "yearly", label: "A year in advance" },
          ]}
          onChange={(value) => {
            setPayment(value);
            props.onEdit?.();
          }}
        />
      ) : null}
      <Button type="submit" variant={props.variant} aria-disabled={props.busy}>
        {props.busy ? props.busyLabel : props.label}
      </Button>
    </form>
  );
}
