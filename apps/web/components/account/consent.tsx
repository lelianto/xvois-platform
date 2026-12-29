"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Load } from "@/components/account/parts";
import { currentPath, go, signInPath } from "@/components/account/navigate";
import { refreshSession, useSession } from "@/components/account/session";
import { ErrorLine } from "@/components/account/sign-in";
import {
  firstPick,
  nothingPicked,
  PICK_A_SITE,
  pickedDomains,
  SiteChoice,
  type SiteOption,
  type SitePick,
} from "@/components/account/site-choice";
import { useStepUp } from "@/components/account/step-up";
import { NEVER_TEXT } from "@/components/account/text";
import { useAction, useLoad } from "@/components/account/use-load";
import { FlowPage } from "@/components/flow-page";
import { Stage } from "@/components/page-container";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { ApiError, api } from "@/lib/api-client";

interface ConsentRequest {
  client: { id: string; name: string; host: string; uri?: string };
  scopes: Array<{ scope: string; text: string }>;
  redirectHost: string;
  sites: SiteOption[];
}

type Answer = { request: ConsentRequest; email?: string } | { bad: string };

/** The request exactly as the assistant wrote it. The server reads it again with the decision. */
const query = () => window.location.search.replace(/^\?/, "");

export function Consent() {
  const load = useCallback(async (): Promise<Answer> => {
    try {
      const [request, session] = await Promise.all([
        api<ConsentRequest>(`/api/oauth/request?${query()}`),
        refreshSession().catch(() => undefined),
      ]);
      return { request, email: session?.account?.email };
    } catch (error) {
      // A request that is wrong stays wrong. Trying again helps only with the other errors.
      if (error instanceof ApiError && (error.status === 422 || error.status === 400)) return { bad: error.message };
      throw error;
    }
  }, []);
  const { state, retry } = useLoad(load);
  // Keeps the header and this page on the same answer.
  useSession();

  return (
    <FlowPage title="Connect an assistant" lead="An AI assistant asks to act for you. Check who is asking before you allow it.">
      <Stage className="mx-auto mt-12 max-w-measure">
        <div className="rounded-panel bg-surface p-6 shadow-panel sm:p-8">
          <Load of={state} what="the request" onRetry={retry}>
            {(answer) => ("bad" in answer ? <BadRequest text={answer.bad} /> : <Decision request={answer.request} email={answer.email} />)}
          </Load>
        </div>
      </Stage>
    </FlowPage>
  );
}

function BadRequest({ text }: { text: string }) {
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  return (
    <>
      <h2 ref={title} tabIndex={-1} className="text-heading outline-none">
        This request does not work
      </h2>
      <Notice tone="danger" className="mt-4">
        {text}
      </Notice>
      <p className="mt-4 text-muted">
        Nothing was shared, and no access was given. Close this page and connect again from the assistant. If it happens again, tell the
        people who make the assistant.
      </p>
    </>
  );
}

/** An answer to this computer can be read by any program on it, so the address of the assistant proves less. */
const isThisComputer = (host: string) => /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])(:\d+)?$/i.test(host);

function Decision({ request, email }: { request: ConsentRequest; email?: string }) {
  const { client, scopes, redirectHost, sites } = request;
  const { run, dialog } = useStepUp();
  const { busy, error, act } = useAction();
  const [pick, setPick] = useState<SitePick>(() => firstPick(sites));
  const [siteError, setSiteError] = useState<string | null>(null);
  const [answered, setAnswered] = useState<"allowed" | "refused" | null>(null);
  const sitePart = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLHeadingElement>(null);
  const local = isThisComputer(redirectHost);

  useEffect(() => {
    if (answered) end.current?.focus();
  }, [answered]);

  function decide(approve: boolean) {
    if (approve && nothingPicked(pick)) {
      setSiteError(PICK_A_SITE);
      sitePart.current?.querySelector<HTMLElement>('input[type="checkbox"]')?.focus();
      return;
    }
    setSiteError(null);
    void act(approve ? "allow" : "refuse", async () => {
      const body = {
        query: query(),
        approve,
        scopes: approve ? scopes.map((item) => item.scope) : [],
        domains: approve ? pickedDomains(pick) : [],
      };
      const result = await run(() => api<{ redirectTo: string }>("/api/oauth/decision", { method: "POST", body }));
      if (!result.done) return;
      setAnswered(approve ? "allowed" : "refused");
      go(result.value.redirectTo);
    });
  }

  if (answered) {
    return (
      <>
        <h2 ref={end} tabIndex={-1} className="text-heading outline-none">
          {answered === "allowed" ? `${client.name} is connected` : "You refused the request"}
        </h2>
        <p className="mt-2 text-muted">
          {answered === "allowed" ? "You can disconnect it at any time in your account. " : "No access was given. "}
          Going back to the assistant. If nothing happens, close this page.
        </p>
      </>
    );
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="text-heading break-words">{client.host}</h2>
        {local ? null : <Badge variant="success">Address checked</Badge>}
      </div>
      <p className="mt-2 break-words text-muted">
        It calls itself <strong className="text-ink">{client.name}</strong>. XVOIS cannot check this name. Go by the address above.
      </p>
      {local ? (
        <Notice tone="attention" className="mt-4">
          The answer goes to a program on this computer, and any program here could ask in this name. Continue only if you started this
          yourself a moment ago.
        </Notice>
      ) : redirectHost !== client.host ? (
        <Notice tone="attention" className="mt-4">
          After your answer you go to <strong>{redirectHost}</strong>, which is another address. Continue only if you know it.
        </Notice>
      ) : null}
      <div className="mt-6 space-y-6">
        <div>
          <h3>What it may do</h3>
          <ul className="mt-2 list-disc space-y-1 pl-6">
            {scopes.map((item) => (
              <li key={item.scope}>{item.text}</li>
            ))}
          </ul>
        </div>
        <div>
          <h3>What it can never do</h3>
          <p className="mt-1 text-muted">{NEVER_TEXT}</p>
        </div>
        <div ref={sitePart}>
          <SiteChoice sites={sites} pick={pick} onChange={setPick} error={siteError} />
        </div>
        <div>
          <h3>Until when</h3>
          <p className="mt-1 text-muted">For 90 days, or until you disconnect it in your account.</p>
        </div>
      </div>
      <div className="mt-6 flex flex-col gap-2 sm:flex-row">
        <Button aria-disabled={busy !== null} onClick={() => decide(true)}>
          {busy === "allow" ? "Connecting..." : "Allow"}
        </Button>
        <Button variant="secondary" aria-disabled={busy !== null} onClick={() => decide(false)}>
          {busy === "refuse" ? "Refusing..." : "Refuse"}
        </Button>
      </div>
      {error ? <ErrorLine text={error} /> : null}
      {email ? (
        <p className="mt-4 text-note break-words text-muted">
          You are signed in as {email}.{" "}
          <Button variant="ghost" size="sm" onClick={() => go(signInPath(currentPath()))}>
            Use another account
          </Button>
        </p>
      ) : null}
      {dialog}
    </>
  );
}
