"use client";

import { AlertTriangle, CheckCircle2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface ToastMessage {
  id: number;
  tone: "success" | "error";
  title: string;
  description?: string;
}

/** The result of an action, shown above the page. */
export function Toast({ toast, onDismiss }: { toast: ToastMessage; onDismiss: () => void }) {
  const isError = toast.tone === "error";
  const Icon = isError ? AlertTriangle : CheckCircle2;
  return (
    <div className="pointer-events-none fixed inset-x-4 bottom-4 z-50 flex justify-end sm:inset-x-8 sm:bottom-8">
      <div
        role={isError ? "alert" : "status"}
        aria-live={isError ? "assertive" : "polite"}
        className="pointer-events-auto flex w-full max-w-dialog items-start gap-3 rounded-panel bg-surface py-3 pr-2 pl-4 shadow-overlay"
      >
        <Icon className={cn("mt-3 size-5 shrink-0 sm:mt-2", isError ? "text-danger" : "text-teal")} aria-hidden="true" />
        <div className="min-w-0 flex-1 py-2 sm:py-1">
          <p className="font-medium">{toast.title}</p>
          {toast.description ? <p className="text-note break-words text-muted">{toast.description}</p> : null}
        </div>
        <Button variant="ghost" size="icon" onClick={onDismiss} aria-label="Dismiss notification">
          <X className="size-4" aria-hidden="true" />
        </Button>
      </div>
    </div>
  );
}
