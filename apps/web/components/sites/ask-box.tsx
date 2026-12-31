"use client";

import type { Answer } from "@xvois/onboarding/contract";
import { type FormEvent, type ReactNode, useId, useRef, useState } from "react";
import { messageOf, SourceLink } from "@/components/sites/parts";
import { type SendVoice, VoiceQuestion } from "@/components/sites/voice-question";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { plainText } from "@/lib/sites-client";

interface Turn {
  id: number;
  question: string;
  answer?: Answer;
  error?: string;
}

/** Asks an agent and shows where each answer comes from. Answers are always shown as plain text. */
export function AskBox(props: {
  ask: (question: string) => Promise<Answer>;
  onAnswer?: () => void;
  actions?: (answer: Answer) => ReactNode;
  voice?: SendVoice;
  /** Questions that a click asks at once. */
  examples?: readonly string[];
  /** `secondary` when another button is the main one now. */
  variant?: "default" | "secondary";
  help?: string;
}) {
  const id = useId();
  const [question, setQuestion] = useState("");
  const [missing, setMissing] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const nextId = useRef(0);
  const busy = turns.some((turn) => !turn.answer && !turn.error);

  async function ask(text: string) {
    const asked = text.trim();
    if (busy) return;
    if (!asked) {
      setMissing(true);
      return;
    }
    const turn: Turn = { id: nextId.current++, question: asked };
    const finish = (result: Partial<Turn>) => setTurns((all) => all.map((item) => (item.id === turn.id ? { ...item, ...result } : item)));
    setTurns((all) => [...all, turn]);
    setQuestion("");
    try {
      finish({ answer: await props.ask(asked) });
      props.onAnswer?.();
    } catch (error) {
      finish({ error: messageOf(error) });
      // The question comes back, unless a new one is already being typed.
      setQuestion((current) => current || asked);
    }
  }

  const questionField = (trailingAction?: ReactNode) => (
    <Field
      id={`${id}-question`}
      label="Your question"
      autoComplete="off"
      maxLength={500}
      value={question}
      error={missing ? "Type a question first." : null}
      help={props.help}
      trailingAction={trailingAction}
      onChange={(event) => {
        setQuestion(event.target.value);
        setMissing(false);
      }}
      action={
        <Button type="submit" variant={props.variant} aria-disabled={busy}>
          {busy ? "Asking" : "Ask"}
        </Button>
      }
    />
  );

  return (
    <div>
      <div role="log" aria-label="Questions and answers">
        {turns.length > 0 ? (
          <ul className="mb-6 space-y-6">
            {turns.map((turn) => (
              <li key={turn.id}>
                <p className="font-medium break-words">
                  <span className="sr-only">You asked: </span>
                  {turn.question}
                </p>
                {turn.answer ? (
                  <div data-testid="site-answer" className="mt-2">
                    {turn.answer.answered ? null : <p className="text-note font-medium text-copper">No clear answer</p>}
                    <p className="break-words whitespace-pre-wrap">{plainText(turn.answer.text)}</p>
                    {turn.answer.sources.length > 0 ? (
                      <div className="mt-2 text-note text-muted">
                        <p>{turn.answer.sources.length === 1 ? "Source" : "Sources"}</p>
                        <ul>
                          {turn.answer.sources.map((source) => (
                            <li key={source}>
                              <SourceLink url={source} />
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                    {props.actions?.(turn.answer)}
                  </div>
                ) : turn.error ? (
                  <p className="mt-2 font-medium text-danger">{turn.error}</p>
                ) : (
                  <p className="mt-2 text-muted">Looking for the answer...</p>
                )}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {turns.length === 0 && props.examples?.length ? (
        <ul aria-label="Example questions" className="mb-6 flex flex-wrap gap-2">
          {props.examples.map((example) => (
            <li key={example}>
              <Button variant="secondary" size="sm" onClick={() => void ask(example)}>
                {example}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <form
        noValidate
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void ask(question);
        }}
      >
        {props.voice ? (
          <VoiceQuestion
            send={props.voice}
            disabled={busy}
            onAnswer={({ question, answer }) => {
              const turn = { id: nextId.current++, question, answer };
              setTurns((previous) => [...previous, turn]);
            }}
          >
            {questionField}
          </VoiceQuestion>
        ) : (
          questionField()
        )}
      </form>
    </div>
  );
}
