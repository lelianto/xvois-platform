"use client";

import type { Account } from "@xvois/identity/contract";
import { useEffect, useSyncExternalStore } from "react";
import { api } from "@/lib/api-client";

export interface SessionInfo {
  account?: Account;
  /** Signed in during the last 10 minutes. */
  recent: boolean;
  methods: { google: boolean; email: boolean };
}

export type SessionState = { status: "loading" } | { status: "ready"; info: SessionInfo } | { status: "error"; error: unknown };

const LOADING: SessionState = { status: "loading" };

/** One answer for the header and the page, so a page load asks once. */
let state: SessionState = LOADING;
let request: Promise<SessionInfo> | undefined;
const listeners = new Set<() => void>();

function change(next: SessionState) {
  state = next;
  for (const listener of listeners) listener();
}

export function refreshSession(): Promise<SessionInfo> {
  request ??= api<SessionInfo>("/api/auth/session")
    .then(
      (info) => {
        change({ status: "ready", info });
        return info;
      },
      (error) => {
        // An account that is already on the page stays there when a later check fails.
        if (state.status !== "ready") change({ status: "error", error });
        throw error;
      },
    )
    .finally(() => {
      request = undefined;
    });
  return request;
}

/** After the account is gone, or between tests. */
export function forgetSession(next: SessionState = LOADING) {
  change(next);
}

export function useSession(): SessionState {
  const current = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
    () => LOADING,
  );
  useEffect(() => {
    if (state.status === "loading") refreshSession().catch(() => undefined);
  }, []);
  return current;
}
