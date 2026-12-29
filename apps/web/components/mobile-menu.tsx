"use client";

import { Menu, X } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/** A row in a menu: the drawer on a phone and the sidebar use the same one. */
export const MENU_ROW = "flex min-h-11 w-full items-center gap-3 rounded-control px-3 font-medium transition-colors";
export const MENU_QUIET = "text-muted hover:text-ink";
export const MENU_CURRENT = "bg-surface text-ink shadow-panel";

export interface MobileMenuState {
  open: boolean;
  setOpen: (open: boolean) => void;
  button: RefObject<HTMLButtonElement | null>;
}

/** Closes with Escape, and when the window gets as wide as `wide`, because the menu is on the page itself from there. */
export function useMobileMenu(wide: "40rem" | "64rem"): MobileMenuState {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      // The link that had the focus is gone now.
      button.current?.focus();
    };
    const query = window.matchMedia?.(`(min-width: ${wide})`);
    const leave = () => query?.matches && setOpen(false);
    window.addEventListener("keydown", close);
    query?.addEventListener("change", leave);
    return () => {
      window.removeEventListener("keydown", close);
      query?.removeEventListener("change", leave);
    };
  }, [open, wide]);

  return { open, setOpen, button };
}

/** `children` says where the person is now. Without it, the button is only the sign. */
export function MobileMenuButton(props: {
  menu: MobileMenuState;
  controls: string;
  /** Something in the menu waits for the person. */
  dot?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  const { menu, children } = props;
  const { open } = menu;
  const Icon = open ? X : Menu;
  return (
    <button
      ref={menu.button}
      type="button"
      aria-expanded={open}
      aria-controls={open ? props.controls : undefined}
      onClick={() => menu.setOpen(!open)}
      className={cn(
        "inline-flex h-11 min-w-11 items-center justify-center gap-2 rounded-full font-medium",
        children ? "bg-canvas px-4" : "text-ink",
        props.className,
      )}
    >
      {children ? (open ? "Close" : children) : null}
      <span className="sr-only">{open ? (children ? " the menu" : "Close the menu") : children ? ", open the menu" : "Open the menu"}</span>
      {!open && props.dot ? <span className="size-2 shrink-0 rounded-full bg-copper" aria-hidden="true" /> : null}
      <Icon className="size-5 shrink-0" aria-hidden="true" />
    </button>
  );
}

/** Covers the page below the bar. The page behind it must be `inert` while it is open. */
export function MobileMenuPanel({ id, className, children }: { id: string; className?: string; children: ReactNode }) {
  return (
    <div
      id={id}
      className={cn("fixed inset-x-0 top-16 bottom-0 z-20 flex flex-col gap-6 overflow-y-auto overscroll-contain bg-canvas p-4", className)}
    >
      {children}
    </div>
  );
}
