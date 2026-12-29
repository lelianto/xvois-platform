"use client";

import { type FormEvent, type ReactNode, useRef, useState } from "react";
import { Button, LINE_LINK } from "@/components/ui/button";
import { Choices } from "@/components/ui/choices";
import { Field } from "@/components/ui/field";
import { keyProblem, modelProblem, PROVIDER_IDS, PROVIDERS, type ProviderId } from "@/lib/agent/providers";
import { cn } from "@/lib/utils";

/** The value of the choice that lets the visitor type a model. No model has this name. */
const OTHER = "other";

export interface ModelChoice {
  provider: ProviderId;
  model: string;
}

/** Takes the visitor's model key. The key goes to onSave and is kept nowhere else. */
export function ModelKeyForm(props: {
  choice: ModelChoice;
  onChoice: (choice: ModelChoice) => void;
  /** Can check the key first, and then says what is wrong with it, or null. */
  onSave: (key: string) => Promise<string | null> | undefined;
  saveLabel?: string;
  /** Stands above the choices. */
  intro?: ReactNode;
  /** Starts the ids of the fields. A second form on the same page needs its own. */
  id?: string;
}) {
  const base = props.id ?? "model";
  const inputRef = useRef<HTMLInputElement>(null);
  const modelRef = useRef<HTMLInputElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [badModel, setBadModel] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const provider = PROVIDERS[props.choice.provider];
  const models: readonly string[] = provider.models;
  const typed = !models.includes(props.choice.model);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (checking) return;
    const model = props.choice.model.trim();
    const wrongModel = typed ? modelProblem(model) : null;
    setBadModel(wrongModel);
    if (wrongModel) {
      modelRef.current?.focus();
      return;
    }
    const key = inputRef.current?.value.trim() ?? "";
    const found = keyProblem(props.choice.provider, key);
    setProblem(found);
    if (found) {
      inputRef.current?.focus();
      return;
    }
    if (typed) props.onChoice({ ...props.choice, model });
    const check = props.onSave(key);
    if (!check) return;
    setChecking(true);
    const refused = await check;
    setChecking(false);
    setProblem(refused);
    if (refused) inputRef.current?.focus();
    else if (inputRef.current) inputRef.current.value = "";
  }

  return (
    <form onSubmit={save} noValidate className="space-y-6 border-t p-4 sm:p-6">
      {props.intro}
      <div className="flex flex-wrap gap-x-8 gap-y-6">
        <Choices
          legend="Model provider"
          name={`${base}-provider`}
          disabled={checking}
          value={props.choice.provider}
          options={PROVIDER_IDS.map((id) => ({ value: id, label: PROVIDERS[id].label }))}
          onChange={(id) => {
            setProblem(null);
            setBadModel(null);
            props.onChoice({ provider: id, model: PROVIDERS[id].models[0] });
          }}
        />
        <Choices
          legend="Model"
          name={`${base}-name`}
          disabled={checking}
          value={typed ? OTHER : props.choice.model}
          options={[
            ...models.map((model) => ({ value: model, label: model })),
            ...(provider.anyModel ? [{ value: OTHER, label: "Other" }] : []),
          ]}
          onChange={(model) => {
            setBadModel(null);
            props.onChoice({ ...props.choice, model: model === OTHER ? "" : model });
          }}
        />
      </div>
      {typed ? (
        <Field
          ref={modelRef}
          id={`${base}-other`}
          label="Model name"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={100}
          value={props.choice.model}
          error={badModel}
          onChange={(event) => {
            setBadModel(null);
            props.onChoice({ ...props.choice, model: event.target.value });
          }}
          help={`Exactly as ${provider.label} writes it. The model must be able to call tools.`}
        />
      ) : null}
      <Field
        ref={inputRef}
        id={`${base}-key`}
        label={`${provider.label} API key`}
        type="password"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        placeholder={provider.keyPlaceholder}
        data-agent-check="key"
        error={problem}
        readOnly={checking}
        onChange={() => setProblem(null)}
        action={
          <Button type="submit" data-agent-check="key-save" aria-disabled={checking}>
            {checking ? "Checking key..." : (props.saveLabel ?? "Save key")}
          </Button>
        }
        help={
          <>
            Sent only to {provider.label}, never to XVOIS. Forgotten when you close the chat.
            <a href={provider.keyPage} target="_blank" rel="noreferrer" className={cn(LINE_LINK, "flex w-fit")}>
              Get a key
            </a>
          </>
        }
      />
    </form>
  );
}
