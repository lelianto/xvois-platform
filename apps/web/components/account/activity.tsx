"use client";

import type { AuditEntry } from "@xvois/identity/contract";
import { useCallback, useState } from "react";
import { Load, useSaid } from "@/components/account/parts";
import { ErrorLine } from "@/components/account/sign-in";
import { activityText, moment } from "@/components/account/text";
import { useAction, useLoad } from "@/components/account/use-load";
import { Block } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api-client";

const loadPage = async (before?: string) =>
  (await api<{ entries: AuditEntry[] }>(`/api/account/activity${before ? `?before=${encodeURIComponent(before)}` : ""}`)).entries;

/** A short first page cannot have older entries, so the button would only disappoint. */
const FEW = 10;

export function Activity({ names }: { names: ReadonlyMap<string, string> }) {
  const { state, retry } = useLoad(useCallback(() => loadPage(), []));
  const { busy, error, act } = useAction();
  const { say, said } = useSaid();
  const [older, setOlder] = useState<AuditEntry[]>([]);
  const [ended, setEnded] = useState(false);

  const more = (last: string) =>
    act("more", async () => {
      const page = await loadPage(last);
      if (page.length === 0) {
        setEnded(true);
        say("There are no older entries.");
        return;
      }
      setOlder((entries) => [...entries, ...page]);
    });

  return (
    <Block id="activity" title="Activity" description="What you, your agents and XVOIS did in this account. The newest is first.">
      <Load of={state} what="your activity" onRetry={retry}>
        {(first) => {
          const entries = [...first, ...older];
          const last = entries.at(-1);
          if (!last) return <p>Nothing has happened yet.</p>;
          return (
            <>
              <ol aria-label="Activity" className="space-y-3">
                {entries.map((entry) => (
                  <li key={entry.id}>
                    <p className="break-words">{activityText(entry, names)}</p>
                    <time dateTime={entry.at} className="text-note text-muted">
                      {moment(entry.at)}
                    </time>
                  </li>
                ))}
              </ol>
              {ended || first.length < FEW ? null : (
                <Button variant="secondary" className="mt-6" aria-disabled={busy !== null} onClick={() => more(last.id)}>
                  {busy ? "Loading older entries..." : "Show older entries"}
                </Button>
              )}
            </>
          );
        }}
      </Load>
      <div className="mt-4">{said}</div>
      {error ? <ErrorLine text={error} /> : null}
    </Block>
  );
}
