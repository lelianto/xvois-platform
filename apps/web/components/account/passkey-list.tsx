"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import { ConfirmDialog, useAsk } from "@/components/account/ask";
import { Load, Row, Rows, useSaid } from "@/components/account/parts";
import { createPasskey, type Passkey, passkeyErrorText, passkeyOptions, passkeysWork } from "@/components/account/passkeys";
import { ErrorLine } from "@/components/account/sign-in";
import type { useStepUp } from "@/components/account/step-up";
import { day } from "@/components/account/text";
import { useAction, useLoad } from "@/components/account/use-load";
import { Block } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { api, errorText } from "@/lib/api-client";

const loadPasskeys = async () => (await api<{ passkeys: Passkey[] }>("/api/account/passkeys")).passkeys;

export function PasskeyList({ run }: { run: ReturnType<typeof useStepUp>["run"] }) {
  const { state, reload, retry } = useLoad(loadPasskeys);
  const { busy, error, setError, act } = useAction();
  const { say, said } = useSaid();
  const { ask, dialog } = useAsk(ConfirmDialog);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState<string | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (naming) nameInput.current?.focus();
  }, [naming]);

  function add(event: FormEvent) {
    event.preventDefault();
    const chosen = name.trim();
    if (!chosen) {
      setNameError("Give the passkey a name, so that you know it later.");
      nameInput.current?.focus();
      return;
    }
    setNameError(null);
    void act(
      "add",
      async () => {
        const options = await run(passkeyOptions);
        if (!options.done) return;
        await createPasskey(options.value, chosen);
        await reload();
        setNaming(false);
        setName("");
        say(`${chosen} is added. You can use it the next time you sign in.`);
      },
      (caught) => passkeyErrorText(caught, "add"),
    );
  }

  async function remove(passkey: Passkey) {
    const yes = await ask({
      title: `Remove ${passkey.name}?`,
      text: "You can no longer sign in with it. Google and email codes keep working.",
      action: "Remove passkey",
    });
    if (!yes) return;
    await act(
      passkey.id,
      async () => {
        const result = await run(() => api(`/api/account/passkeys/${encodeURIComponent(passkey.id)}`, { method: "DELETE" }));
        if (!result.done) return;
        await reload();
        say(`${passkey.name} is removed.`);
      },
      errorText,
    );
  }

  return (
    <Block
      id="passkeys"
      title="Passkeys"
      description="Sign in with your fingerprint, your face or the PIN of your device. No email code is needed."
    >
      {said}
      <Load of={state} what="your passkeys" onRetry={retry}>
        {(passkeys) => (
          <>
            {passkeys.length === 0 ? (
              <p>You have no passkey yet.</p>
            ) : (
              <Rows label="Passkeys">
                {passkeys.map((passkey) => (
                  <Row
                    key={passkey.id}
                    title={passkey.name}
                    detail={`Added on ${day(passkey.createdAt)}. ${passkey.lastUsedAt ? `Last used on ${day(passkey.lastUsedAt)}.` : "Not used yet."}`}
                    action={
                      <Button
                        variant="secondary"
                        size="sm"
                        aria-label={busy === passkey.id ? undefined : `Remove ${passkey.name}`}
                        aria-disabled={busy !== null}
                        onClick={() => remove(passkey)}
                      >
                        {busy === passkey.id ? "Removing..." : "Remove"}
                      </Button>
                    }
                  />
                ))}
              </Rows>
            )}
            {!passkeysWork() ? (
              <p className="mt-4 text-note text-muted">This browser cannot make passkeys. Open this page in another browser to add one.</p>
            ) : naming ? (
              <form onSubmit={add} noValidate className="mt-6">
                <Field
                  ref={nameInput}
                  id="passkey-name"
                  label="Name of the passkey"
                  help="For example the device it is on, such as My laptop."
                  autoComplete="off"
                  maxLength={60}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  error={nameError}
                />
                <div className="mt-4 flex flex-wrap gap-2">
                  <Button type="submit" aria-disabled={busy !== null}>
                    {busy === "add" ? "Follow the steps of your device..." : "Create passkey"}
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setNaming(false);
                      setNameError(null);
                      setError(null);
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            ) : (
              <Button variant="secondary" className="mt-4" onClick={() => setNaming(true)}>
                Add a passkey
              </Button>
            )}
          </>
        )}
      </Load>
      {error ? <ErrorLine text={error} /> : null}
      {dialog}
    </Block>
  );
}
