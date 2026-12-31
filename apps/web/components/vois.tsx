"use client";

import { ArrowUp, X } from "lucide-react";
import Image from "next/image";
import { usePathname, useRouter } from "next/navigation";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { useBuyerSearch } from "@/components/buyer-search-context";
import { PageContainer } from "@/components/page-container";
import { VoiceField } from "@/components/search-voice";
import { Button, buttonVariants } from "@/components/ui/button";
import styles from "@/components/vois-mascot.module.css";
import { XvoisLogo } from "@/components/xvois-mark";
import { VOIS_CHAT_PATH } from "@/lib/seller-search";
import { hasMobileBuyerNavigation } from "@/lib/site-nav";
import { cn } from "@/lib/utils";

export function VoisBrand() {
  return (
    <>
      <span className="sr-only">Vois</span>
      <span aria-hidden="true">
        <XvoisLogo />
      </span>
    </>
  );
}

export function VoisBar({ title, close, pageAligned = false }: { title: ReactNode; close: ReactNode; pageAligned?: boolean }) {
  return (
    <header className="shrink-0">
      <PageContainer className={cn("flex items-center justify-between gap-2", pageAligned ? "h-16" : "py-2 sm:px-4")}>
        {title}
        {close}
      </PageContainer>
    </header>
  );
}

export function VoisAvatar({ floating = false }: { floating?: boolean }) {
  return (
    <span data-vois-avatar aria-hidden="true" className={cn(styles.launcher, "relative block size-11 shrink-0 sm:size-12")}>
      <span className={styles.shadow} />
      <Image
        src="/vois.webp"
        alt=""
        width={48}
        height={48}
        sizes="(min-width: 40rem) 48px, 44px"
        className={cn("relative size-full object-contain", floating && styles.pet)}
      />
    </span>
  );
}

export function VoisMessage({ children }: { children: ReactNode }) {
  return (
    <p className="ml-auto w-fit max-w-measure rounded-panel bg-teal-tint px-4 py-3 break-words">
      <span className="sr-only">You: </span>
      <span>{children}</span>
    </p>
  );
}

export function BudgetSearchLink() {
  const search = useBuyerSearch();
  return (
    <a
      href={VOIS_CHAT_PATH}
      className={buttonVariants()}
      aria-haspopup={search ? "dialog" : undefined}
      onClick={(event) => {
        if (!search || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey)
          return;
        event.preventDefault();
        search.setTrigger(event.currentTarget);
      }}
    >
      Find sellers with Vois
    </a>
  );
}

export function Vois() {
  const search = useBuyerSearch();
  const trigger = search?.trigger;
  const setTrigger = search?.setTrigger;
  const router = useRouter();
  const pathname = usePathname();
  const open = Boolean(trigger);
  const [question, setQuestion] = useState("");
  const [submitted, setSubmitted] = useState("");
  const [settled, setSettled] = useState(false);
  const [language, setLanguage] = useState<"en-US" | "id-ID">("en-US");
  const [mobile, setMobile] = useState(false);
  const [swipeOffset, setSwipeOffset] = useState(0);
  const swipeStart = useRef<{ x: number; y: number }>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null);
  const backdrop = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const expanded = submitted !== "";
  const sheet = open && mobile && !expanded;
  const inChat = pathname === VOIS_CHAT_PATH || pathname === "/search";

  useEffect(() => {
    const media = window.matchMedia?.("(width < 40rem)");
    if (!media) return;
    const update = () => setMobile(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, []);

  useEffect(() => {
    if (open && !expanded) {
      if (navigator.languages.some((locale) => /^id\b/i.test(locale))) setLanguage("id-ID");
      if (!sheet) field.current?.focus({ preventScroll: true });
    }
  }, [open, expanded, sheet]);

  useEffect(() => {
    if (!expanded) return;
    // The timer also covers a viewport change that interrupts the transition.
    const timer = window.setTimeout(() => setSettled(true), window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 500);
    return () => window.clearTimeout(timer);
  }, [expanded]);

  useEffect(() => {
    if (!settled || !inChat || search?.handoff) return;
    setTrigger?.(null);
    setQuestion("");
    setSubmitted("");
    setSettled(false);
    window.requestAnimationFrame(() => {
      const target = document.querySelector<HTMLElement>("main h2[tabindex='-1']") ?? document.getElementById("vois-chat-title");
      target?.focus({ preventScroll: true });
    });
  }, [settled, inChat, search?.handoff, setTrigger]);

  useEffect(() => {
    const dialog = panel.current;
    if ((!expanded && !sheet) || !dialog?.parentElement) return;
    const background = [...dialog.parentElement.children].filter(
      (element): element is HTMLElement =>
        element instanceof HTMLElement && element !== dialog && element !== backdrop.current && !element.inert,
    );
    const oldOverflow = document.body.style.overflow;
    if (sheet) document.body.style.overflow = "hidden";
    for (const element of background) element.inert = true;
    closeButton.current?.focus({ preventScroll: true });
    return () => {
      for (const element of background) element.inert = false;
      if (sheet) document.body.style.overflow = oldOverflow;
    };
  }, [expanded, sheet]);

  function send(event: FormEvent) {
    event.preventDefault();
    const words = question.trim();
    if (!words || expanded || !search) return;
    field.current?.blur();
    setSubmitted(words);
    search.setHandoff({ question: words, language });
    router.push(VOIS_CHAT_PATH);
  }

  function close() {
    resetSwipe();
    if (expanded) {
      search?.setHandoff(null);
      setSubmitted("");
      setSettled(false);
      if (!inChat) return;
    }
    setTrigger?.(null);
    window.requestAnimationFrame(() => (trigger?.isConnected ? trigger : launcher.current)?.focus());
  }

  function resetSwipe() {
    swipeStart.current = null;
    setSwipeOffset(0);
  }

  if (inChat && !expanded) return null;

  return open ? (
    <>
      {sheet ? (
        <button
          type="button"
          ref={backdrop}
          tabIndex={-1}
          aria-label="Dismiss sheet"
          className="fixed inset-0 z-40 bg-ink/40"
          onClick={close}
        />
      ) : null}
      <aside
        ref={panel}
        role="dialog"
        aria-labelledby="vois-title"
        aria-modal={expanded || sheet || undefined}
        data-vois-expanded={expanded}
        data-vois-sheet={sheet || undefined}
        data-vois-dragging={swipeOffset > 0 || undefined}
        style={sheet && swipeOffset > 0 ? { transform: `translateY(${swipeOffset}px)` } : undefined}
        className={cn(styles.panel, "fixed z-40 flex flex-col overflow-clip border bg-surface shadow-panel")}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            close();
          } else if (expanded && event.key === "Tab") {
            event.preventDefault();
          } else if (sheet && event.key === "Tab") {
            const controls = event.currentTarget.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled])");
            const first = controls[0];
            const last = controls[controls.length - 1];
            if (first && last && document.activeElement === (event.shiftKey ? first : last)) {
              event.preventDefault();
              (event.shiftKey ? last : first).focus();
            }
          }
        }}
      >
        {sheet ? (
          <div
            aria-hidden="true"
            data-vois-sheet-handle
            className="grid h-6 shrink-0 touch-none cursor-grab place-items-center active:cursor-grabbing"
            onPointerDown={(event) => {
              if (!event.isPrimary || event.button !== 0) return;
              swipeStart.current = { x: event.clientX, y: event.clientY };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              const start = swipeStart.current;
              if (start) setSwipeOffset(Math.max(0, event.clientY - start.y));
            }}
            onPointerUp={(event) => {
              const start = swipeStart.current;
              if (start && event.clientY - start.y > Math.max(72, Math.abs(event.clientX - start.x))) close();
              else resetSwipe();
            }}
            onPointerCancel={resetSwipe}
            onLostPointerCapture={resetSwipe}
          >
            <span className="h-1 w-9 rounded-full bg-ink/25" />
          </div>
        ) : null}
        <VoisBar
          pageAligned={expanded}
          title={
            <h2 id="vois-title" className="font-semibold">
              <VoisBrand />
            </h2>
          }
          close={
            <Button
              ref={closeButton}
              variant="ghost"
              size="icon"
              aria-label={expanded ? "Cancel opening search" : "Close Vois"}
              onClick={close}
            >
              <X aria-hidden="true" className="size-4" />
            </Button>
          }
        />
        {expanded ? (
          <div className={cn(styles.column, "mt-auto pb-24")} aria-live="polite">
            <VoisMessage>{submitted}</VoisMessage>
            <div className="mt-3 flex items-center gap-3">
              <VoisAvatar floating />
              <p className="text-note text-muted">Opening Vois…</p>
            </div>
          </div>
        ) : (
          <form noValidate onSubmit={send} className="mt-auto p-4">
            <VoiceField
              id="vois-question"
              ref={field}
              label={<span className="sr-only">Message Vois</span>}
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              maxLength={300}
              placeholder="Message Vois"
              autoComplete="off"
              language={language}
              onTranscript={(text) => setQuestion(text.slice(0, 300))}
              confirmation="Review the message, then press Send."
              inlineAction
              action={
                <Button type="submit" size="icon" className="sm:size-11" aria-label="Send" disabled={!question.trim()}>
                  <ArrowUp aria-hidden="true" className="size-5" />
                </Button>
              }
            />
          </form>
        )}
      </aside>
    </>
  ) : (
    <button
      type="button"
      aria-label="Open Vois"
      ref={launcher}
      className={cn(
        styles.launcher,
        "fixed right-4 bottom-4 z-40 grid size-20 place-items-center rounded-full sm:right-8 sm:bottom-8 sm:size-24",
        hasMobileBuyerNavigation(pathname) && "max-sm:hidden",
      )}
      onClick={(event) => setTrigger?.(event.currentTarget)}
    >
      <span className={styles.shadow} aria-hidden="true" />
      <Image
        src="/vois.webp"
        alt=""
        width={96}
        height={96}
        sizes="(min-width: 40rem) 96px, 80px"
        className={cn(styles.pet, "pointer-events-none relative size-full object-contain")}
      />
    </button>
  );
}
