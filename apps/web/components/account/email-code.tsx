"use client";

import type { Account } from "@xvois/identity/contract";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { ApiError, api, errorText } from "@/lib/api-client";

const WAIT_SECONDS = 30;

/** The server says what went wrong. These say what to do now. */
const CODE_PROBLEMS: Record<string, string> = {
  CODE_WRONG: "This code is not right. Use the code from the newest email.",
  CODE_EXPIRED: "This code is too old. Send a new one and use that.",
  TOO_MANY_TRIES: "Too many wrong codes. Send a new one and use that.",
};

/** Sign in with a code from an email: first the address, then the code, in the same place. */
export function EmailCode(props: {
  /** Known when a signed-in person confirms who they are. Then nobody types it. */
  email?: string;
  /** Another way to sign in is the main one here. */
  quiet?: boolean;
  submitLabel: string;
  onStep?: (step: "email" | "code") => void;
  onSignedIn: (account: Account) => void;
}) {
  const id = useId();
  const [email, setEmail] = useState(props.email ?? "");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"email" | "code">("email");
  const [busy, setBusy] = useState<"send" | "verify" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  const [wait, setWait] = useState(0);
  const emailInput = useRef<HTMLInputElement>(null);
  const codeInput = useRef<HTMLInputElement>(null);
  const moved = useRef(false);

  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait(wait - 1), 1_000);
    return () => clearTimeout(timer);
  }, [wait]);

  useEffect(() => {
    if (!moved.current) return;
    (step === "code" ? codeInput : emailInput).current?.focus();
  }, [step]);

  function show(next: "email" | "code") {
    moved.current = true;
    setStep(next);
    setError(null);
    setCode("");
    props.onStep?.(next);
  }

  async function send() {
    if (busy) return;
    const address = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      setError("Enter your full email address, such as name@example.com.");
      emailInput.current?.focus();
      return;
    }
    setBusy("send");
    setError(null);
    setSaid("");
    try {
      await api("/api/auth/email/start", { method: "POST", body: { email: address } });
      setEmail(address);
      setWait(WAIT_SECONDS);
      setSaid(`We sent a code to ${address}.`);
      if (step === "email") show("code");
      else {
        setCode("");
        codeInput.current?.focus();
      }
    } catch (caught) {
      setError(errorText(caught));
      if (caught instanceof ApiError && caught.wait) setWait(caught.wait);
      (step === "code" ? codeInput : emailInput).current?.focus();
    } finally {
      setBusy(null);
    }
  }

  async function verify() {
    if (busy) return;
    if (code.length !== 6) {
      setError("Enter all 6 digits of the code.");
      codeInput.current?.focus();
      return;
    }
    setBusy("verify");
    setError(null);
    try {
      const { account } = await api<{ account: Account }>("/api/auth/email/verify", { method: "POST", body: { email, code } });
      props.onSignedIn(account);
    } catch (caught) {
      const problem = caught instanceof ApiError ? caught.problem : undefined;
      setError(problem && Object.hasOwn(CODE_PROBLEMS, problem) ? (CODE_PROBLEMS[problem] as string) : errorText(caught));
      if (problem === "CODE_EXPIRED" || problem === "TOO_MANY_TRIES") {
        // Only a new code helps now, so it must not have to wait.
        setCode("");
        setWait(0);
      }
      codeInput.current?.focus();
      codeInput.current?.select();
    } finally {
      setBusy(null);
    }
  }

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void (step === "email" ? send() : verify());
  };

  return (
    <form onSubmit={submit} noValidate>
      <p role="status" className={said ? "mb-4 text-ink" : "sr-only"}>
        {said}
        {said ? " It can take a minute. Look in your spam folder too." : ""}
      </p>
      {step === "email" ? (
        <>
          {props.email ? (
            error && (
              <p role="alert" className="mb-2 text-note font-medium text-danger">
                {error}
              </p>
            )
          ) : (
            <Field
              ref={emailInput}
              id={`${id}-email`}
              label="Email address"
              type="email"
              name="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              error={error}
            />
          )}
          <Button
            type="submit"
            variant={props.quiet ? "secondary" : "default"}
            className={props.email ? "w-full" : "mt-4 w-full"}
            aria-disabled={busy === "send"}
          >
            {busy === "send" ? "Sending the code..." : "Email me a code"}
          </Button>
        </>
      ) : (
        <>
          <Field
            ref={codeInput}
            id={`${id}-code`}
            label="6-digit code"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            value={code}
            // No maxLength: it would cut a pasted "123 456" before the space is taken out.
            onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
            error={error}
          />
          <Button type="submit" className="mt-4 w-full" aria-disabled={busy === "verify"}>
            {busy === "verify" ? "Checking..." : props.submitLabel}
          </Button>
          <div className="mt-2 flex flex-wrap justify-center gap-2">
            <Button variant="ghost" size="sm" disabled={wait > 0} aria-disabled={busy === "send"} onClick={send}>
              {busy === "send" ? "Sending a new code..." : wait > 0 ? `Send a new code in ${wait} s` : "Send a new code"}
            </Button>
            {props.email ? null : (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setSaid("");
                  show("email");
                }}
              >
                Use another email
              </Button>
            )}
          </div>
        </>
      )}
    </form>
  );
}
