"use client";

import type { Account } from "@xvois/identity/contract";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { Activity } from "@/components/account/activity";
import { Agents, loadGrants } from "@/components/account/agents";
import { ConfirmDialog, useAsk } from "@/components/account/ask";
import { Devices } from "@/components/account/devices";
import { currentPath, go, signInPath } from "@/components/account/navigate";
import { PasskeyList } from "@/components/account/passkey-list";
import { forgetSession, refreshSession, useSession } from "@/components/account/session";
import { ErrorLine } from "@/components/account/sign-in";
import { useStepUp } from "@/components/account/step-up";
import { useAction, useLoad } from "@/components/account/use-load";
import { AppShell, Block } from "@/components/app-shell";
import { Page } from "@/components/page-container";
import { Button, buttonVariants, TEXT_LINK } from "@/components/ui/button";
import { api, errorText } from "@/lib/api-client";

export function AccountPage() {
  const session = useSession();
  const [deleted, setDeleted] = useState(false);
  const account = session.status === "ready" ? session.info.account : undefined;
  const signedOut = session.status === "ready" && !account && !deleted;

  useEffect(() => {
    if (signedOut) go(signInPath(currentPath()));
  }, [signedOut]);

  if (deleted) return <Deleted />;
  if (account) return <SignedIn account={account} onDeleted={() => setDeleted(true)} />;
  return (
    <AppShell
      current="/account"
      place="Account"
      title="Account"
      lead="Who can use your account: your devices, your passkeys and your agents."
    >
      {session.status === "error" ? (
        <div role="alert">
          <p>{errorText(session.error)}</p>
          <Button variant="secondary" className="mt-4" onClick={() => refreshSession().catch(() => undefined)}>
            Try again
          </Button>
        </div>
      ) : signedOut ? (
        <p role="status">
          You are not signed in.{" "}
          <Link href={signInPath("/account")} className={TEXT_LINK}>
            Sign in to see your account
          </Link>
        </p>
      ) : (
        <p role="status" className="text-muted">
          Loading your account...
        </p>
      )}
    </AppShell>
  );
}

/** The parts of the page, in their order. The ids are on the blocks themselves. */
const PARTS = [
  ["agents", "Agents with access"],
  ["passkeys", "Passkeys"],
  ["devices", "Devices"],
  ["activity", "Activity"],
  ["delete", "Delete account"],
] as const;

function SignedIn({ account, onDeleted }: { account: Account; onDeleted: () => void }) {
  const { run, dialog } = useStepUp();
  const grants = useLoad(loadGrants);
  const { busy, error, act } = useAction();
  const names = useMemo(
    () => new Map(grants.state.status === "ready" ? grants.state.data.map((grant) => [grant.id, grant.client.name]) : []),
    [grants.state],
  );

  const signOut = () =>
    act("signout", async () => {
      await api("/api/auth/signout", { method: "POST", body: {} });
      go("/");
    });

  return (
    <AppShell
      current="/account"
      place="Account"
      title="Account"
      lead={
        <>
          You are signed in as <span className="break-words text-ink">{account.email}</span>.
        </>
      }
      action={
        <>
          <Button variant="secondary" aria-disabled={busy !== null} onClick={signOut}>
            {busy ? "Signing out..." : "Sign out"}
          </Button>
          {error ? <ErrorLine text={error} /> : null}
        </>
      }
    >
      <nav aria-label="On this page" className="mb-8 -ml-4 flex flex-wrap gap-x-2">
        {PARTS.map(([id, label]) => (
          <a key={id} href={`#${id}`} className={buttonVariants({ variant: "ghost", size: "sm" })}>
            {label}
          </a>
        ))}
      </nav>
      <Agents grants={grants.state} reload={grants.reload} retry={grants.retry} run={run} />
      <PasskeyList run={run} />
      <Devices />
      <Activity names={names} />
      <DeleteAccount email={account.email} run={run} onDeleted={onDeleted} />
      {dialog}
    </AppShell>
  );
}

function DeleteAccount(props: { email: string; run: ReturnType<typeof useStepUp>["run"]; onDeleted: () => void }) {
  const { busy, error, act } = useAction();
  const { ask, dialog } = useAsk(ConfirmDialog);

  async function remove() {
    const yes = await ask({
      title: "Delete your account for good?",
      text: (
        <>
          <p>
            This deletes the account of <strong className="break-words text-ink">{props.email}</strong>. Nobody can bring it back, and that
            includes us.
          </p>
          <p>Your sites are removed and their agents go offline at once. All your devices are signed out, and your agents lose access.</p>
          <p>Records of purchases you authorized stay as proof of the order, without a link to your account.</p>
        </>
      ),
      action: "Delete my account",
    });
    if (!yes) return;
    await act("delete", async () => {
      const result = await props.run(() => api("/api/account", { method: "DELETE" }));
      if (!result.done) return;
      props.onDeleted();
      forgetSession();
      refreshSession().catch(() => undefined);
    });
  }

  return (
    <Block
      id="delete"
      title="Delete account"
      description="Removes your account and your sites from XVOIS. Your own website does not change."
    >
      <p>Your agents go offline, and customers can no longer ask them for prices. This cannot be undone.</p>
      <Button variant="secondary" className="mt-4" aria-disabled={busy !== null} onClick={remove}>
        {busy ? "Deleting your account..." : "Delete account"}
      </Button>
      {error ? <ErrorLine text={error} /> : null}
      {dialog}
    </Block>
  );
}

function Deleted() {
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => line.current?.focus(), []);
  return (
    <Page title="Account" lead="Your account is deleted.">
      <p ref={line} role="status" tabIndex={-1} className="mx-auto mt-6 max-w-measure text-center outline-none">
        Your account is deleted, and your sites are no longer on XVOIS. If you want to come back, sign in and start a new account.{" "}
        <Link href="/" className={TEXT_LINK}>
          Go to the home page
        </Link>
      </p>
    </Page>
  );
}
