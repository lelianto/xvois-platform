"use client";

import { AlertCircle, Check, Lock, X } from "lucide-react";
import { type FormEvent, type KeyboardEvent, type RefObject, useEffect, useRef, useState } from "react";
import { type ModelChoice, ModelKeyForm } from "@/components/model-key-form";
import { type PartnerAccess, PartnerPrices, type ReadPartner } from "@/components/partner-access";
import { Button, buttonVariants } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { Screen } from "@/components/ui/screen";
import { AgentError } from "@/lib/agent/network";
import { type ChatMessage, hideKeys, looksLikeKey, PROVIDERS, requestModel } from "@/lib/agent/providers";
import { type AgentStep, runTurn } from "@/lib/agent/run";
import type { SiteAgent } from "@/lib/agent/site";
import { cn } from "@/lib/utils";

interface Turn {
  id: number;
  question: string;
  steps: AgentStep[];
  partner?: ReadPartner;
  answer?: string;
  error?: string;
  /** The provider did not accept the key for this question. */
  keyRefused?: boolean;
}

const DEMO_QUESTION = "What would 50 users cost at the example seller?";
const COLUMN = "mx-auto w-full max-w-bar px-4 sm:px-6";

function TurnView({ turn, busy }: { turn: Turn; busy: boolean }) {
  return (
    <li className="space-y-3">
      <p className="font-medium break-words whitespace-pre-wrap">
        <span className="sr-only">You: </span>
        {turn.question}
      </p>
      {turn.steps.length > 0 ? (
        <ul aria-label="What the agent did" className="space-y-1 text-note text-muted">
          {turn.steps.map((step, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: steps are only ever added at the end.
            <li key={index} className={cn("flex items-start gap-2", !step.ok && "text-danger")}>
              {step.ok ? (
                <Check className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              ) : (
                <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              )}
              <span className="min-w-0 break-words">{step.text}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {turn.partner ? <PartnerPrices site={turn.partner} /> : null}
      {turn.answer ? (
        <p data-testid="agent-answer" className="break-words whitespace-pre-wrap">
          <span className="sr-only">Agent: </span>
          {turn.answer}
        </p>
      ) : null}
      {turn.steps.flatMap(({ link }) =>
        link ? (
          // A new tab, so the chat stays open.
          <a
            key={link.href}
            href={link.href}
            target="_blank"
            rel="noreferrer"
            className={buttonVariants({ variant: "secondary", className: "w-fit" })}
          >
            {link.label} (new tab)
          </a>
        ) : (
          []
        ),
      )}
      {turn.error ? (
        <Notice tone="danger" role="alert">
          {turn.error}
        </Notice>
      ) : null}
      {busy ? <p className="text-muted">Working...</p> : null}
    </li>
  );
}

/**
 * One chat session with the site's published agent, over the whole screen. The agent runs in the visitor's browser with
 * the visitor's own model key. Everything in here is gone when it closes.
 */
export function ChatScreen(props: {
  /** Holds the key. It is empty when the session ends. */
  keyRef: RefObject<string>;
  choice: ModelChoice;
  onChoice: (choice: ModelChoice) => void;
  /** Checks a new key and keeps it in keyRef. Says what is wrong with it, or null. */
  onKey: (key: string) => Promise<string | null>;
  loadAgent: () => Promise<SiteAgent>;
  partners: PartnerAccess;
  /** The name of a partner that the agent can ask for prices, for the first suggestion. */
  partner?: string;
  /** The card that the screen grows out of. */
  from: RefObject<HTMLElement | null>;
  onClosed: () => void;
}) {
  const { keyRef, choice, partners } = props;
  const [turns, setTurns] = useState<Turn[]>([]);
  const [message, setMessage] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [changingKey, setChangingKey] = useState(false);
  const [asking, setAsking] = useState(false);
  const [closing, setClosing] = useState(false);
  const stopRef = useRef<AbortController | null>(null);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const last = turns.at(-1);
  const provider = PROVIDERS[choice.provider];

  useEffect(() => {
    // On a phone the keyboard would cover the suggestions, so the field waits for a tap there.
    const target = window.matchMedia?.("(pointer: fine)").matches === false ? titleRef.current : messageRef.current;
    target?.focus({ preventScroll: true });
    return () => stopRef.current?.abort();
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: follow the newest line whenever the turns change.
  useEffect(() => {
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [turns]);

  function end() {
    stopRef.current?.abort();
    keyRef.current = "";
    setAsking(false);
    setClosing(true);
  }

  /** Closes at once when there is nothing to lose. */
  function leave(): boolean {
    if (closing) return true;
    if (turns.length > 0) {
      setAsking(true);
      return false;
    }
    end();
    return true;
  }

  async function ask(question: string) {
    const text = question.trim();
    if (!text || busy || closing) return;
    if (looksLikeKey(text) || text.includes(keyRef.current)) {
      setNotice("Your message contains an API key, so it was not sent. Remove the key first.");
      return;
    }
    const id = Date.now();
    const controller = new AbortController();
    const update = (change: (turn: Turn) => Partial<Turn>) =>
      setTurns((current) => current.map((turn) => (turn.id === id ? { ...turn, ...change(turn) } : turn)));
    const history: ChatMessage[] = turns.flatMap((turn) =>
      turn.answer
        ? [
            { role: "user" as const, text: turn.question },
            { role: "assistant" as const, text: turn.answer },
          ]
        : [],
    );
    stopRef.current = controller;
    setMessage("");
    setNotice(null);
    setBusy(true);
    setTurns((current) => [...current, { id, question: text, steps: [] }]);
    try {
      const agent = await props.loadAgent();
      const answer = await runTurn({
        network: agent.network,
        tools: agent.tools,
        history,
        message: text,
        signal: controller.signal,
        knownPartners: partners.known(),
        onStep: (step) => update((turn) => ({ steps: [...turn.steps, step] })),
        contactPartner: async (ref) => {
          const partner = await partners.reach(ref, agent.allowedPeers, controller.signal);
          update(() => ({ partner }));
          return partner;
        },
        callModel: (call) => requestModel({ ...call, ...choice, apiKey: keyRef.current, signal: controller.signal }),
      });
      update(() => ({ answer }));
    } catch (error) {
      const known = error instanceof AgentError;
      const problem = known ? error.message : "Something went wrong on this page. Reload it, then try again.";
      const keyRefused = known && error.code === "KEY_REFUSED";
      update(() => ({ error: hideKeys(problem, keyRef.current), keyRefused }));
      if (keyRefused) setMessage(text);
    } finally {
      setBusy(false);
    }
    messageRef.current?.focus();
  }

  return (
    <Screen labelledBy="chat-title" from={props.from} closing={closing} onLeave={leave} onClosed={props.onClosed}>
      <header data-part className="border-b">
        <div className="flex items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="min-w-0">
            <h2 ref={titleRef} id="chat-title" tabIndex={-1} className="font-medium outline-none">
              Chat with XVOIS
            </h2>
            <p data-testid="key-status" className="flex items-start gap-1 text-note text-muted">
              <Lock className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">
                Your {provider.label} key, only in this tab. Model: {choice.model}
              </span>
            </p>
          </div>
          <Button variant="secondary" size="sm" className="shrink-0" onClick={leave}>
            <X className="size-4" aria-hidden="true" />
            Close
          </Button>
        </div>
      </header>

      <div
        ref={logRef}
        data-part
        role="log"
        aria-label="Conversation"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must be reachable by keyboard.
        tabIndex={0}
        className="min-h-0 flex-1 overflow-y-auto focus-visible:-outline-offset-2"
      >
        <div className={cn(COLUMN, "flex min-h-full flex-col py-8")}>
          {turns.length > 0 ? (
            <ul className="space-y-8">
              {turns.map((turn) => (
                <TurnView key={turn.id} turn={turn} busy={busy && turn === last} />
              ))}
            </ul>
          ) : (
            <div className="my-auto text-center">
              <p className="text-heading">What do you want to know?</p>
              <p className="mt-2 text-muted">The agent asks sellers for prices. It cannot order, pay or agree.</p>
            </div>
          )}
        </div>
      </div>

      <div data-part className="border-t">
        {changingKey ? (
          <div className="mx-auto w-full max-w-bar">
            <ModelKeyForm
              id="chat-model"
              choice={choice}
              onChoice={props.onChoice}
              saveLabel="Use this key"
              onSave={async (key) => {
                const refused = await props.onKey(key);
                if (!refused) setChangingKey(false);
                return refused;
              }}
            />
          </div>
        ) : (
          <form
            noValidate
            onSubmit={(event: FormEvent) => {
              event.preventDefault();
              void ask(message);
            }}
            className={cn(COLUMN, "py-4 sm:py-6")}
          >
            {turns.length === 0 ? (
              <div className="mb-4 flex flex-wrap gap-2">
                {[props.partner ? `What does ${props.partner} charge?` : "What does XVOIS do?", DEMO_QUESTION].map((question) => (
                  <Button key={question} variant="secondary" size="sm" onClick={() => void ask(question)}>
                    {question}
                  </Button>
                ))}
              </div>
            ) : null}
            {last?.keyRefused && !busy ? (
              <Button variant="secondary" size="sm" className="mb-4" onClick={() => setChangingKey(true)}>
                Change key
              </Button>
            ) : null}
            {notice ? (
              <p role="alert" className="mb-3 font-medium text-danger">
                {notice}
              </p>
            ) : null}
            <Label htmlFor="agent-message">Your question</Label>
            <div className="mt-2 flex items-end gap-2">
              <Textarea
                ref={messageRef}
                id="agent-message"
                data-agent-check="input"
                rows={1}
                maxLength={2000}
                value={message}
                onChange={(event) => {
                  setMessage(event.target.value);
                  setNotice(null);
                }}
                onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
                  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  void ask(message);
                }}
                className="field-sizing-content max-h-40 resize-none"
              />
              {busy ? (
                <Button variant="secondary" onClick={() => stopRef.current?.abort()}>
                  Stop
                </Button>
              ) : null}
              <Button
                type="submit"
                data-agent-check="send"
                disabled={busy || !message.trim()}
                className={busy ? "max-sm:hidden" : undefined}
              >
                Send
              </Button>
            </div>
          </form>
        )}
      </div>

      {asking ? (
        <Modal
          title="End this chat?"
          onClose={() => setAsking(false)}
          actions={
            <>
              <Button variant="secondary" onClick={() => setAsking(false)}>
                Keep chatting
              </Button>
              <Button onClick={end}>End chat</Button>
            </>
          }
        >
          <p>Your key and this conversation are forgotten.</p>
        </Modal>
      ) : null}
    </Screen>
  );
}
