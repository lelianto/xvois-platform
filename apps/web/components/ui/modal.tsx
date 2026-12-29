"use client";

import { type ReactNode, useEffect, useId, useRef } from "react";

/** A question that must be answered first. The browser keeps the focus inside it, and Escape calls onClose. */
export function Modal({
  title,
  onClose,
  actions,
  children,
}: {
  title: string;
  onClose: () => void;
  actions: ReactNode;
  children: ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const id = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-text`}
      onKeyDown={(event) => {
        // The browser can close several dialogs with one Escape. This one answers alone.
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className="m-auto w-[calc(100%-2rem)] max-w-dialog rounded-panel bg-surface p-6 text-ink shadow-overlay backdrop:bg-ink/40"
    >
      <h2 id={`${id}-title`} className="text-heading">
        {title}
      </h2>
      <div id={`${id}-text`} className="mt-3 space-y-3 text-muted">
        {children}
      </div>
      <div className="mt-6 flex flex-wrap justify-end gap-2">{actions}</div>
    </dialog>
  );
}
