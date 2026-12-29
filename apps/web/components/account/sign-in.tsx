"use client";

import { useEffect, useRef, useState } from "react";
import { EmailCode } from "@/components/account/email-code";
import { GoogleLink } from "@/components/account/google-link";
import { go } from "@/components/account/navigate";
import { passkeyErrorText, passkeysWork, signInWithPasskey } from "@/components/account/passkeys";
import { refreshSession, type SessionInfo, useSession } from "@/components/account/session";
import { FlowPage } from "@/components/flow-page";
import { Stage } from "@/components/page-container";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { api, errorText } from "@/lib/api-client";
import { forgetPending, isPreviewPath } from "@/lib/pending-site";

const GOOGLE_PROBLEMS: Record<string, string> = {
  GOOGLE_CANCELLED: "You left Google before it was finished, so you are not signed in. Try again, or use an email code.",
  GOOGLE_FAILED: "Google could not tell us who you are. Try again, or use an email code.",
  EMAIL_NEEDS_CODE: "Google cannot confirm this email address for us. Enter it below, and we send you a code to check that it is yours.",
};

/** `next` must already be a checked local path. */
export function SignIn({ next, problem }: { next: string; problem?: string }) {
  const session = useSession();
  const notice = useRef<HTMLDivElement>(null);

  useEffect(() => notice.current?.focus(), []);

  return (
    <FlowPage
      {...(isPreviewPath(next)
        ? {
            step: 1,
            back: { label: "Back to your preview", href: next, onClick: forgetPending },
            title: "Sign in to keep your agent",
            lead: "Your preview is saved. New here or coming back, it is the same step.",
          }
        : { title: "Sign in", lead: "New here or coming back, it is the same step. The first time, we create your account." })}
    >
      <Stage className="mx-auto mt-12 max-w-measure">
        <div className="rounded-panel bg-surface p-6 shadow-panel sm:p-8">
          {problem ? (
            <Notice ref={notice} tone="attention" role="alert" tabIndex={-1} className="mb-6 outline-none">
              {Object.hasOwn(GOOGLE_PROBLEMS, problem)
                ? GOOGLE_PROBLEMS[problem]
                : "The sign-in did not work. Try again, or use an email code."}
            </Notice>
          ) : null}
          {session.status === "loading" ? <p role="status">Getting the ways to sign in...</p> : null}
          {session.status === "error" ? (
            <div role="alert">
              <p>{errorText(session.error)}</p>
              <Button variant="secondary" className="mt-4" onClick={() => refreshSession().catch(() => undefined)}>
                Try again
              </Button>
            </div>
          ) : null}
          {session.status === "ready" ? <Ways info={session.info} next={next} codeOnly={problem === "EMAIL_NEEDS_CODE"} /> : null}
        </div>
      </Stage>
    </FlowPage>
  );
}

/** `codeOnly`: Google was just tried and cannot help with this address. */
function Ways({ info, next, codeOnly }: { info: SessionInfo; next: string; codeOnly: boolean }) {
  const [sent, setSent] = useState(false);
  const [entering, setEntering] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { email } = info.methods;
  const google = info.methods.google && !(codeOnly && email);
  const passkey = passkeysWork();

  function finish() {
    setEntering(true);
    go(next);
  }

  async function withPasskey() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await signInWithPasskey();
      finish();
    } catch (caught) {
      setError(passkeyErrorText(caught, "use"));
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    setError(null);
    try {
      await api("/api/auth/signout", { method: "POST", body: {} });
      await refreshSession();
    } catch (caught) {
      setError(errorText(caught));
    }
  }

  if (entering) return <p role="status">You are signed in. Opening your page...</p>;
  if (info.account) {
    return (
      <>
        <p>
          You are already signed in as <strong className="break-words">{info.account.email}</strong>.
        </p>
        {error ? <ErrorLine text={error} /> : null}
        <div className="mt-6 flex flex-wrap gap-2">
          <Button onClick={finish}>Continue</Button>
          <Button variant="secondary" onClick={signOut}>
            Use another account
          </Button>
        </div>
      </>
    );
  }
  if (!google && !email)
    return <p>Signing in is not available right now. Everything that is public still works. Please try again later.</p>;
  return (
    <>
      {google && !sent ? <GoogleLink next={next} /> : null}
      {google && email && !sent ? <p className="my-4 text-center text-note text-muted">or</p> : null}
      {email ? <EmailCode submitLabel="Sign in" onStep={(step) => setSent(step === "code")} onSignedIn={finish} /> : null}
      {passkey && !sent ? (
        <div className="mt-6 text-center">
          <p className="text-note text-muted">Did you add a passkey to your account?</p>
          <Button variant="ghost" aria-disabled={busy} onClick={withPasskey}>
            {busy ? "Waiting for your passkey..." : "Sign in with a passkey"}
          </Button>
          {error ? <ErrorLine text={error} /> : null}
        </div>
      ) : null}
    </>
  );
}

export function ErrorLine({ text }: { text: string }) {
  return (
    <p role="alert" className="mt-2 text-note font-medium text-danger">
      {text}
    </p>
  );
}
