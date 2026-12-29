import type { ReactNode } from "react";
import { SignatureStrip } from "@/components/signature-strip";
import type { Tone } from "@/components/ui/badge";

/** The quote as a document: what it is for, the total, and the signature that proves it. */
export function QuoteSlip(props: {
  title: ReactNode;
  seller: string;
  status?: ReactNode;
  total: ReactNode;
  totalNote: ReactNode;
  signature?: string;
  tone: Tone;
  /** Draws the signature in another way, for a scene where it is still being made. */
  seal?: ReactNode;
  /** Says in words what the drawing shows. */
  signatureNote: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="rounded-panel bg-surface shadow-panel">
      <div className="p-4 sm:p-6">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            {props.title}
            <p className="text-muted">{props.seller}</p>
          </div>
          {props.status}
        </div>
        <div className="mt-6">{props.total}</div>
        <p className="mt-2 text-muted tabular-nums">{props.totalNote}</p>
        <div className="mt-6">{props.seal ?? <SignatureStrip signature={props.signature} tone={props.tone} />}</div>
        <div className="mt-3 text-note text-muted">{props.signatureNote}</div>
      </div>
      {props.children ? <div className="space-y-6 border-t p-4 sm:p-6">{props.children}</div> : null}
    </div>
  );
}
