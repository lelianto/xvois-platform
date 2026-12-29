"use client";

import type { Account } from "@xvois/identity/contract";
import { useCallback, useState } from "react";
import { useAsk } from "@/components/account/ask";
import { EmailCode } from "@/components/account/email-code";
import { currentPath, go, signInPath } from "@/components/account/navigate";
import { type Passkey, passkeyErrorText, passkeysWork, signInWithPasskey } from "@/components/account/passkeys";
import { refreshSession, type SessionInfo } from "@/components/account/session";
import { ErrorLine } from "@/components/account/sign-in";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { api, errorText, needsStepUp } from "@/lib/api-client";

export type StepUpResult<T> = { done: true; value: T } | { done: false };

/**
 * For steps that need a fresh sign-in. `run` tries the action. When the server asks who it is, the dialog opens, and after
 * the sign-in the action runs again. `{ done: false }` means the person cancelled. Every other error is thrown.
 * Show `dialog` anywhere on the page.
 */
export function useStepUp() {
  const { ask, dialog } = useAsk(StepUpDialog);
  const run = useCallback(
    async <T,>(action: () => Promise<T>): Promise<StepUpResult<T>> => {
      try {
        return { done: true, value: await action() };
      } catch (error) {
        if (!needsStepUp(error)) throw error;
      }
      const [info, hasPasskey] = await Promise.all([refreshSession(), knowsPasskey()]);
      if (!info.account) {
        go(signInPath(currentPath()));
        return { done: false };
      }
      if (!(await ask({ account: info.account, methods: info.methods, hasPasskey }))) return { done: false };
      return { done: true, value: await action() };
    },
    [ask],
  );
  return { run, dialog };
}

/** Offers a passkey only to people who have one. When that cannot be found out, it is offered. */
async function knowsPasskey(): Promise<boolean> {
  if (!passkeysWork()) return false;
  try {
    return (await api<{ passkeys: Passkey[] }>("/api/account/passkeys")).passkeys.length > 0;
  } catch {
    return true;
  }
}

interface Question {
  account: Account;
  methods: SessionInfo["methods"];
  hasPasskey: boolean;
}

function StepUpDialog({ account, methods, hasPasskey, onAnswer }: Question & { onAnswer: (confirmed: boolean) => void }) {
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [other, setOther] = useState<string | null>(null);

  function finish(signedIn: Account) {
    // The server refuses a sign-in of another account here. If one comes through anyway, the action must not run for it.
    if (signedIn.id === account.id) onAnswer(true);
    else setOther(signedIn.email);
  }

  async function withPasskey() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      finish(await signInWithPasskey());
    } catch (caught) {
      setError(passkeyErrorText(caught, "use"));
    } finally {
      setBusy(false);
    }
  }

  /** Google does not count as a confirmation, because it often answers without asking the person. A new session does. */
  async function startAgain() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api("/api/auth/signout", { method: "POST", body: {} });
      go(signInPath(currentPath()));
    } catch (caught) {
      setError(errorText(caught));
      setBusy(false);
    }
  }

  if (other) {
    const reopen = () => go(currentPath());
    return (
      <Modal title="This is another account" onClose={reopen} actions={<Button onClick={reopen}>Open the page again</Button>}>
        <p role="alert">
          You are now signed in as <strong className="break-words text-ink">{other}</strong>, but this page belongs to{" "}
          <strong className="break-words text-ink">{account.email}</strong>. Nothing was changed.
        </p>
      </Modal>
    );
  }

  return (
    <Modal
      title="Confirm that it is you"
      onClose={() => onAnswer(false)}
      actions={
        <Button variant="secondary" onClick={() => onAnswer(false)}>
          Cancel
        </Button>
      }
    >
      <p>
        This step matters for your account, so sign in once more as <strong className="break-words text-ink">{account.email}</strong>. Then
        it continues by itself.
      </p>
      {hasPasskey && !sent ? (
        <div>
          <Button className="w-full" aria-disabled={busy} onClick={withPasskey}>
            {busy ? "Waiting for your passkey..." : "Use a passkey"}
          </Button>
          {error ? <ErrorLine text={error} /> : null}
        </div>
      ) : null}
      {methods.email ? (
        <EmailCode
          email={account.email}
          quiet={hasPasskey}
          submitLabel="Confirm"
          onStep={(step) => setSent(step === "code")}
          onSignedIn={finish}
        />
      ) : null}
      {!hasPasskey && !methods.email ? (
        <div>
          <p>Sign out and sign in again. Then you come back to this page and press the button once more.</p>
          <Button className="mt-4 w-full" aria-disabled={busy} onClick={startAgain}>
            {busy ? "Signing out..." : "Sign out and sign in again"}
          </Button>
          {error ? <ErrorLine text={error} /> : null}
        </div>
      ) : null}
    </Modal>
  );
}
