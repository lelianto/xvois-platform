"use client";

import { type ReactNode, type RefObject, useEffect, useRef } from "react";

const OPEN_MS = 500;
const CLOSE_MS = 350;
/** Starts gently, so the eye sees where the screen comes from, and comes to rest slowly. */
const EASE = "cubic-bezier(0.45, 0, 0.1, 1)";
/** How much of the time the frame takes to appear over the element, or to leave it. */
const FADE = 0.2;
const WHOLE = "inset(0px round 0px)";

/** The part of the screen that an element covers, as a cut of the whole screen. */
function cutTo(element: HTMLElement): string {
  const { top, right, bottom, left } = element.getBoundingClientRect();
  const { clientWidth, clientHeight } = document.documentElement;
  return `inset(${top}px ${clientWidth - right}px ${clientHeight - bottom}px ${left}px round ${getComputedStyle(element).borderRadius})`;
}

/**
 * Grows the frame from the element to the whole screen, or back. Only the cut moves, so no text is stretched.
 * Resolves when it is done, and at once for a visitor who asked for less motion.
 */
async function resize(dialog: HTMLDialogElement, from: HTMLElement | null, open: boolean): Promise<void> {
  if (!from || !dialog.animate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const duration = open ? OPEN_MS : CLOSE_MS;
  const both = (small: Keyframe, large: Keyframe) => (open ? [small, large] : [large, small]);
  const frame = { duration, easing: EASE, fill: "both" } as const;
  const moves = [
    dialog.animate(both({ clipPath: cutTo(from) }, { clipPath: WHOLE }), frame),
    // The frame appears over the element and leaves it again, so nothing jumps at either end.
    dialog.animate({ opacity: open ? [0, 1, 1] : [1, 1, 0], offset: open ? [0, FADE, 1] : [0, 1 - FADE, 1] }, { duration, fill: "both" }),
    dialog.animate(both({ opacity: 0 }, { opacity: 1 }), { duration, fill: "both", pseudoElement: "::backdrop" }),
    ...[...dialog.querySelectorAll("[data-part]")].map((part, index) =>
      part.animate(
        open
          ? [
              { opacity: 0, transform: "translateY(0.75rem)" },
              { opacity: 1, transform: "none" },
            ]
          : [{ opacity: 1 }, { opacity: 0 }],
        { duration: duration * (open ? 0.6 : 0.3), delay: open ? duration * (0.3 + index * 0.08) : 0, easing: "ease-out", fill: "both" },
      ),
    ),
  ];
  await Promise.all(moves.map((move) => move.finished)).catch(() => undefined);
  // Without this the last frame stays in force and hides later styles, such as the outline of a focused field.
  if (open) for (const move of moves) move.cancel();
}

/**
 * A page of its own on top of this one, without a new address. It grows out of an element and goes back into it.
 * Escape and the Back button of the browser call onLeave, which says whether the screen may close.
 */
export function Screen(props: {
  labelledBy: string;
  /** The element that it grows out of. */
  from: RefObject<HTMLElement | null>;
  /** Set to true to close it. onClosed follows when it is gone. */
  closing: boolean;
  onLeave: () => boolean;
  onClosed: () => void;
  children: ReactNode;
}) {
  const { closing, from } = props;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const state = useRef({ entry: false, gone: false });
  const latest = useRef(props);
  latest.current = props;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const current = state.current;
    const { body, documentElement } = document;
    // The page behind loses its scrollbar and keeps its width, so its parts stay in place.
    body.style.paddingRight = `${window.innerWidth - documentElement.clientWidth}px`;
    dialog.showModal();
    void resize(dialog, from.current, true);
    // An entry of its own, so Back closes the screen and does not leave the page.
    if (!current.entry) window.history.pushState(null, "");
    current.entry = true;
    const back = () => {
      if (!current.entry) return;
      current.entry = latest.current.onLeave() === false;
      if (current.entry) window.history.pushState(null, "");
    };
    window.addEventListener("popstate", back);
    return () => {
      window.removeEventListener("popstate", back);
      dialog.close();
      body.style.paddingRight = "";
    };
  }, [from]);

  useEffect(() => {
    const dialog = dialogRef.current;
    const current = state.current;
    if (!closing || !dialog || current.gone) return;
    current.gone = true;
    if (current.entry) {
      current.entry = false;
      window.history.back();
    }
    void resize(dialog, from.current, false).then(() => {
      // First, because the page behind an open dialog cannot take the focus.
      dialog.close();
      latest.current.onClosed();
    });
  }, [closing, from]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={props.labelledBy}
      className="screen bg-surface text-ink open:flex open:flex-col"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        props.onLeave();
      }}
      onCancel={(event) => {
        event.preventDefault();
        props.onLeave();
      }}
      onClose={(event) => {
        // A browser can close a dialog without asking, for example after a second Back on a phone. The page decides here.
        const dialog = event.currentTarget;
        if (event.target !== dialog || dialog.open || closing || !dialog.isConnected) return;
        dialog.showModal();
        props.onLeave();
      }}
    >
      <div className="flex min-h-0 flex-1 flex-col" inert={closing}>
        {props.children}
      </div>
    </dialog>
  );
}
