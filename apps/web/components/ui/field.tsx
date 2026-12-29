import type * as React from "react";
import type { ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface FieldProps extends React.ComponentProps<"input"> {
  id: string;
  label: ReactNode;
  help?: ReactNode;
  /** Shown above the help. The help stays, because it says how to fix the problem. */
  error?: string | null;
  /** The button that uses this field. It sits next to it, or below it on a phone. */
  action?: ReactNode;
}

/** A labelled field with its help and error text, connected for screen readers. */
export function Field({ id, label, help, error, action, ...input }: FieldProps) {
  const describedBy = [error ? `${id}-error` : "", help ? `${id}-help` : ""].filter(Boolean).join(" ");
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <div className="mt-2 flex flex-col gap-2 sm:flex-row">
        <Input id={id} aria-invalid={Boolean(error)} aria-describedby={describedBy || undefined} {...input} />
        {action}
      </div>
      {error ? (
        <p id={`${id}-error`} role="alert" className="mt-2 text-note font-medium text-danger">
          {error}
        </p>
      ) : null}
      {help ? (
        <p id={`${id}-help`} className="mt-2 text-note text-muted">
          {help}
        </p>
      ) : null}
    </div>
  );
}
