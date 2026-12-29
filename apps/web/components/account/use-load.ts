"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { currentPath, go, signInPath } from "@/components/account/navigate";
import { errorText, isSignedOut } from "@/lib/api-client";

export type Loaded<T> = { status: "loading" } | { status: "ready"; data: T } | { status: "error"; message: string };

/** Loads data for a part of a page. `load` must stay the same function between renders. */
export function useLoad<T>(load: () => Promise<T>) {
  const [state, setState] = useState<Loaded<T>>({ status: "loading" });
  const alive = useRef(true);

  const reload = useCallback(async () => {
    try {
      const data = await load();
      if (alive.current) setState({ status: "ready", data });
    } catch (error) {
      if (!alive.current) return;
      if (isSignedOut(error)) return go(signInPath(currentPath()));
      setState({ status: "error", message: errorText(error) });
    }
  }, [load]);

  useEffect(() => {
    alive.current = true;
    void reload();
    return () => {
      alive.current = false;
    };
  }, [reload]);

  const retry = useCallback(() => {
    setState({ status: "loading" });
    return reload();
  }, [reload]);

  return { state, reload, retry };
}

/** Runs one action at a time. `busy` names the one that runs, so its button can say so. */
export function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);

  const act = useCallback(async (name: string, work: () => Promise<void>, text: (error: unknown) => string = errorText) => {
    if (running.current) return;
    running.current = true;
    setBusy(name);
    setError(null);
    try {
      await work();
    } catch (caught) {
      if (isSignedOut(caught)) go(signInPath(currentPath()));
      else setError(text(caught));
    } finally {
      running.current = false;
      setBusy(null);
    }
  }, []);

  return { busy, error, setError, act };
}
