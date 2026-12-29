"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChatScreen } from "@/components/chat-screen";
import { useDealConsent } from "@/components/deal-consent";
import { type ModelChoice, ModelKeyForm } from "@/components/model-key-form";
import { PartnerPrices, type ReadPartner, usePartnerAccess } from "@/components/partner-access";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { refusedKey } from "@/lib/agent/key-check";
import { AgentError, type PartnerRef } from "@/lib/agent/network";
import { PROVIDERS } from "@/lib/agent/providers";
import { loadSiteAgent, type SiteAgent } from "@/lib/agent/site";

/** Real prices of a partner without a key, and the start of a chat with the visitor's own model key. */
export function AgentChat() {
  // The key lives in this ref only: not in state, the page, storage, an address or a log.
  const keyRef = useRef("");
  const cardRef = useRef<HTMLElement>(null);
  const [choice, setChoice] = useState<ModelChoice>({ provider: "deepseek", model: PROVIDERS.deepseek.models[0] });
  const [chatting, setChatting] = useState(false);
  const [site, setSite] = useState<SiteAgent | null>(null);
  const [shown, setShown] = useState<ReadPartner[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const partners = usePartnerAccess();
  const { askVisitor, question } = useDealConsent();

  const loadAgent = useCallback(async (): Promise<SiteAgent> => {
    if (site) return site;
    const loaded = await loadSiteAgent({ askVisitor });
    setSite(loaded);
    return loaded;
  }, [site, askVisitor]);

  useEffect(() => {
    let left = false;
    loadSiteAgent({ askVisitor }).then(
      (loaded) => left || setSite(loaded),
      () => left || setProblem("This site's agent files could not be loaded. Reload the page, then try again."),
    );
    return () => {
      left = true;
    };
  }, [askVisitor]);

  async function showPrices(ref: PartnerRef) {
    setProblem(null);
    setBusy(true);
    try {
      const { allowedPeers } = await loadAgent();
      const read = await partners.reach(ref, allowedPeers, new AbortController().signal);
      setShown((current) => [...current, read]);
    } catch (error) {
      setProblem(error instanceof AgentError ? error.message : "Something went wrong on this page. Reload it, then try again.");
    } finally {
      setBusy(false);
    }
  }

  async function keepKey(key: string): Promise<string | null> {
    const refused = await refusedKey(choice.provider, key);
    if (!refused) keyRef.current = key;
    return refused;
  }

  // Someone who said no, or met an error, can ask again. Prices already shown need no second button.
  const unread = (site?.partners ?? []).filter((partner) => !shown.some(({ ref }) => ref.url === partner.url));

  return (
    <section ref={cardRef} data-agent-chat aria-labelledby="agent-chat-title" className="rounded-panel bg-surface shadow-panel">
      {shown.length > 0 || problem || unread.length > 0 ? (
        <div className="space-y-4 p-4 sm:p-6">
          {shown.map((partner) => (
            <PartnerPrices key={partner.ref.url} site={partner} />
          ))}
          {problem ? (
            <Notice tone="danger" role="alert">
              {problem}
            </Notice>
          ) : null}
          {unread.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {unread.map((partner) => (
                <Button key={partner.url} variant="secondary" disabled={busy} onClick={() => void showPrices(partner)}>
                  Show {partner.label}&apos;s prices
                </Button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      <ModelKeyForm
        choice={choice}
        onChoice={setChoice}
        saveLabel="Start chat"
        onSave={async (key) => {
          const refused = await keepKey(key);
          if (!refused) setChatting(true);
          return refused;
        }}
        intro={
          <div>
            <h3 className="text-heading">Ask your own questions</h3>
            <p className="mt-1 text-muted">For developers. The chat uses your own model key.</p>
          </div>
        }
      />

      {chatting ? (
        <ChatScreen
          keyRef={keyRef}
          choice={choice}
          onChoice={setChoice}
          onKey={keepKey}
          loadAgent={loadAgent}
          partners={partners}
          partner={site?.partners[0]?.label}
          from={cardRef}
          onClosed={() => {
            setChatting(false);
            cardRef.current?.querySelector<HTMLElement>('[data-agent-check="key-save"]')?.focus({ preventScroll: true });
          }}
        />
      ) : null}
      {partners.question}
      {question}
    </section>
  );
}
