"use client";

import { type ComponentType, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";

/** Opens a dialog and waits for its answer. Afterwards the focus is back where it was. */
export function useAsk<Q extends { onAnswer: (answer: never) => void }>(Dialog: ComponentType<Q>) {
  type A = Parameters<Q["onAnswer"]>[0];
  type P = Omit<Q, "onAnswer">;
  const [open, setOpen] = useState<{ props: P; resolve: (answer: A) => void } | null>(null);
  const opener = useRef<Element | null>(null);

  const ask = useCallback((props: P) => {
    opener.current = document.activeElement;
    return new Promise<A>((resolve) => setOpen({ props, resolve }));
  }, []);

  useEffect(() => {
    if (open || !opener.current) return;
    // While the dialog is open the page behind it cannot take the focus, so this waits until it is gone.
    if (opener.current instanceof HTMLElement) opener.current.focus();
    opener.current = null;
  }, [open]);

  const dialog = open ? (
    <Dialog
      {...({
        ...open.props,
        onAnswer: (answer: A) => {
          setOpen(null);
          open.resolve(answer);
        },
      } as unknown as Q)}
    />
  ) : null;
  return { ask, dialog };
}

/** A yes or no question before something that cannot be taken back. Escape means no. */
export function ConfirmDialog(props: { title: string; text: ReactNode; action: string; onAnswer: (yes: boolean) => void }) {
  return (
    <Modal
      title={props.title}
      onClose={() => props.onAnswer(false)}
      actions={
        <>
          <Button variant="secondary" onClick={() => props.onAnswer(false)}>
            Cancel
          </Button>
          <Button onClick={() => props.onAnswer(true)}>{props.action}</Button>
        </>
      }
    >
      {props.text}
    </Modal>
  );
}
