"use client";

import { AGENT_SCOPES } from "@xvois/identity/contract";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { ConfirmDialog, useAsk } from "@/components/account/ask";
import { CheckList, Load, Row, Rows, useSaid } from "@/components/account/parts";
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
import type { useStepUp } from "@/components/account/step-up";
import { day, domainsText, NEVER_TEXT, SCOPE_TEXT, scopeText } from "@/components/account/text";
import { type Loaded, useAction, useLoad } from "@/components/account/use-load";
import { Block } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { CopyField } from "@/components/ui/copy-field";
import { Field } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { api } from "@/lib/api-client";

export interface Grant {
  id: string;
  client: { id: string; name: string; kind: string };
  scopes: string[];
  domains: "all" | string[];
  createdAt: string;
  expiresAt: string;
  lastUsedAt?: string;
}

interface Secret {
  name: string;
  clientId: string;
  clientSecret: string;
}

type Run = ReturnType<typeof useStepUp>["run"];

export const loadGrants = async () => (await api<{ grants: Grant[] }>("/api/grants")).grants;

/** An assistant is known by the address of its own description. Any other id is an agent the person registered here. */
export function assistantHost(grant: Grant): string | undefined {
  return /^https:\/\//i.test(grant.client.id) ? new URL(grant.client.id).host : undefined;
}

export function Agents(props: { grants: Loaded<Grant[]>; reload: () => Promise<void>; retry: () => void; run: Run }) {
  const { reload, run } = props;
  const { busy, error, act } = useAction();
  const { say, said } = useSaid();
  const { ask, dialog } = useAsk(ConfirmDialog);
  const [adding, setAdding] = useState(false);
  const [secret, setSecret] = useState<Secret | null>(null);

  async function disconnect(grant: Grant) {
    const { name } = grant.client;
    const yes = await ask({
      title: `Disconnect ${name}?`,
      text: "It loses its access at once. To use it again, you have to connect it again.",
      action: "Disconnect",
    });
    if (!yes) return;
    await act(`end-${grant.id}`, async () => {
      await api(`/api/grants/${encodeURIComponent(grant.id)}`, { method: "DELETE" });
      if (secret?.clientId === grant.client.id) setSecret(null);
      await reload();
      say(`${name} is disconnected.`);
    });
  }

  async function rotate(grant: Grant) {
    const yes = await ask({
      title: `Make a new secret for ${grant.client.name}?`,
      text: "The old secret stops working at once. The agent cannot sign in until you give it the new one.",
      action: "Make new secret",
    });
    if (!yes) return;
    await act(`rotate-${grant.id}`, async () => {
      const result = await run(() =>
        api<{ clientSecret: string }>(`/api/grants/${encodeURIComponent(grant.id)}/rotate`, { method: "POST", body: {} }),
      );
      if (result.done) setSecret({ name: grant.client.name, clientId: grant.client.id, clientSecret: result.value.clientSecret });
    });
  }

  return (
    <Block
      id="agents"
      title="Agents with access"
      description="AI assistants and programs that may act for you. They never get your password, your codes or your sign-in."
    >
      {said}
      {secret ? (
        <SecretPanel
          key={secret.clientSecret}
          secret={secret}
          onDone={() => {
            setSecret(null);
            say(`${secret.name} is ready. Its secret is no longer shown.`);
          }}
        />
      ) : null}
      <Load of={props.grants} what="your agents" onRetry={props.retry}>
        {(grants) =>
          grants.length === 0 ? (
            <p>No agent has access. When an assistant asks to connect, XVOIS shows you what it wants first.</p>
          ) : (
            <Rows label="Agents with access">
              {grants.map((grant) => {
                const host = assistantHost(grant);
                const { name } = grant.client;
                return (
                  <Row
                    key={grant.id}
                    title={name}
                    detail={
                      <>
                        <p className="break-words">{host ? `Assistant from ${host}` : "Your own agent"}</p>
                        <dl className="mt-2 space-y-2">
                          <Fact term="May">
                            <ul>
                              {grant.scopes.map((scope) => (
                                <li key={scope}>{scopeText(scope)}</li>
                              ))}
                            </ul>
                          </Fact>
                          <Fact term="On">{domainsText(grant.domains)}</Fact>
                          <Fact term="Last used">{grant.lastUsedAt ? day(grant.lastUsedAt) : "Not used yet"}</Fact>
                          <Fact term="Ends">{day(grant.expiresAt)}</Fact>
                        </dl>
                      </>
                    }
                    action={
                      <>
                        {host ? null : (
                          <Button
                            variant="secondary"
                            size="sm"
                            aria-label={busy === `rotate-${grant.id}` ? undefined : `New secret for ${name}`}
                            aria-disabled={busy !== null}
                            onClick={() => rotate(grant)}
                          >
                            {busy === `rotate-${grant.id}` ? "Making a secret..." : "New secret"}
                          </Button>
                        )}
                        <Button
                          variant="secondary"
                          size="sm"
                          aria-label={busy === `end-${grant.id}` ? undefined : `Disconnect ${name}`}
                          aria-disabled={busy !== null}
                          onClick={() => disconnect(grant)}
                        >
                          {busy === `end-${grant.id}` ? "Disconnecting..." : "Disconnect"}
                        </Button>
                      </>
                    }
                  />
                );
              })}
            </Rows>
          )
        }
      </Load>
      {error ? <ErrorLine text={error} /> : null}
      {adding ? (
        <AddAgent
          run={run}
          onCancel={() => setAdding(false)}
          onAdded={async (added) => {
            setAdding(false);
            setSecret(added);
            await reload();
          }}
        />
      ) : secret ? null : (
        <div className="mt-4">
          <Button variant="secondary" onClick={() => setAdding(true)}>
            Add your own agent
          </Button>
          <p className="mt-2 text-note text-muted">
            For a program that you run yourself. An assistant such as Claude connects from its own app.
          </p>
        </div>
      )}
      {dialog}
    </Block>
  );
}

function Fact({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <dt className="w-16 shrink-0">{term}</dt>
      <dd className="min-w-0 break-words text-ink">{children}</dd>
    </div>
  );
}

/** The only moment the secret is on a screen. It is never stored in the browser. */
function SecretPanel({ secret, onDone }: { secret: Secret; onDone: () => void }) {
  const id = useId();
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  const { origin } = window.location;
  return (
    <section aria-labelledby={`${id}-title`} className="mb-6 rounded-panel bg-surface p-6 shadow-panel">
      <h3 ref={title} id={`${id}-title`} tabIndex={-1} className="outline-none">
        Copy the secret of {secret.name} now
      </h3>
      <Notice tone="attention" className="mt-3">
        XVOIS shows this secret only once. Keep it as safe as a password. If you lose it, make a new one.
      </Notice>
      <div className="mt-4 space-y-4">
        <CopyField label="Secret" value={secret.clientSecret} variant="default" />
        <CopyField label="Agent ID" value={secret.clientId} />
      </div>
      <p className="mt-4 text-note break-words text-muted">
        Your agent sends both to {origin}/oauth/token and gets a token for 15 minutes. With it, it can use {origin}/mcp or {origin}/api/v1.
      </p>
      <Button variant="secondary" className="mt-4" onClick={onDone}>
        I have saved it
      </Button>
    </section>
  );
}

const loadSites = async () => (await api<{ sites: SiteOption[] }>("/api/sites")).sites;

function AddAgent(props: { run: Run; onCancel: () => void; onAdded: (secret: Secret) => Promise<void> }) {
  const id = useId();
  const sites = useLoad(loadSites);
  const { busy, error, act } = useAction();
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>(["sites:read"]);
  const [picked, setPicked] = useState<SitePick | null>(null);
  const [problem, setProblem] = useState<{ field: "name" | "scopes" | "sites"; text: string } | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);

  useEffect(() => nameInput.current?.focus(), []);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (sites.state.status !== "ready") return;
    const pick = picked ?? firstPick(sites.state.data);
    const found = !name.trim()
      ? ({ field: "name", text: "Give the agent a name, so that you know it later." } as const)
      : scopes.length === 0
        ? ({ field: "scopes", text: "Choose at least one thing it may do." } as const)
        : nothingPicked(pick)
          ? ({ field: "sites", text: PICK_A_SITE } as const)
          : null;
    setProblem(found);
    if (found) {
      form.current
        ?.querySelector<HTMLElement>(found.field === "name" ? "input" : `[data-part="${found.field}"] input[type="checkbox"]`)
        ?.focus();
      return;
    }
    void act("add", async () => {
      const body = { name: name.trim(), scopes, domains: pickedDomains(pick) };
      const result = await props.run(() =>
        api<{ grant: Grant; clientId: string; clientSecret: string }>("/api/grants/agents", { method: "POST", body }),
      );
      if (result.done) {
        await props.onAdded({ name: body.name, clientId: result.value.clientId, clientSecret: result.value.clientSecret });
      }
    });
  }

  return (
    <form ref={form} onSubmit={submit} noValidate aria-labelledby={`${id}-title`} className="mt-6 space-y-6 rounded-panel p-6 shadow-panel">
      <h3 id={`${id}-title`}>Add your own agent</h3>
      <Field
        ref={nameInput}
        id={`${id}-name`}
        label="Name of the agent"
        help="Only you see it, for example Nightly check."
        autoComplete="off"
        maxLength={60}
        value={name}
        onChange={(event) => setName(event.target.value)}
        error={problem?.field === "name" ? problem.text : null}
      />
      <div data-part="scopes">
        <CheckList
          legend="What it may do"
          options={AGENT_SCOPES.map((scope) => ({ value: scope, label: SCOPE_TEXT[scope] }))}
          value={scopes}
          onChange={setScopes}
          error={problem?.field === "scopes" ? problem.text : null}
          errorId={`${id}-scopes-error`}
        />
        <p className="mt-2 text-note text-muted">{NEVER_TEXT}</p>
      </div>
      <Load of={sites.state} what="your sites" onRetry={sites.retry}>
        {(list) => (
          <div data-part="sites">
            <SiteChoice
              sites={list}
              pick={picked ?? firstPick(list)}
              onChange={setPicked}
              error={problem?.field === "sites" ? problem.text : null}
            />
          </div>
        )}
      </Load>
      <p className="text-note text-muted">The access ends after 90 days, or when you disconnect the agent.</p>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={sites.state.status !== "ready"} aria-disabled={busy !== null}>
          {busy ? "Adding the agent..." : "Add agent"}
        </Button>
        <Button variant="secondary" onClick={props.onCancel}>
          Cancel
        </Button>
      </div>
      {error ? <ErrorLine text={error} /> : null}
    </form>
  );
}
