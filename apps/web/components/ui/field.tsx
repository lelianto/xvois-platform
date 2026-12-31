import type * as React from "react";
import type { ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

interface FieldProps extends React.ComponentProps<"input"> {
  id: string;
  label: ReactNode;
  help?: ReactNode;
  /** Shown above the help. The help stays, because it says how to fix the problem. */
  error?: string | null;
  /** The button that uses this field. It sits next to it, or below it on a phone. */
  action?: ReactNode;
  inlineAction?: boolean;
  /** An icon button that sits inside the right edge of the input. */
  trailingAction?: ReactNode;
}

/** A labelled field with its help and error text, connected for screen readers. */
export function Field({ id, label, help, error, action, inlineAction, trailingAction, className, ...input }: FieldProps) {
  const describedBy = [error ? `${id}-error` : "", help ? `${id}-help` : ""].filter(Boolean).join(" ");
  const control = (
    <Input
      id={id}
      aria-invalid={Boolean(error)}
      aria-describedby={describedBy || undefined}
      className={cn(className, Boolean(trailingAction) && "pr-12")}
      {...input}
    />
  );
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <div className={cn("mt-2 flex gap-2", !inlineAction && "flex-col sm:flex-row")}>
        {trailingAction ? (
          <div className="relative min-w-0 flex-1">
            {control}
            {trailingAction}
          </div>
        ) : (
          control
        )}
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
