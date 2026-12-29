import { XvoisError } from "@xvois/shared";
import type { Store } from "@xvois/store";
import type { Accounts } from "./accounts.js";
import { checkAuthSecret, createEmailCodes, type EmailCodes } from "./email-codes.js";
import { createGoogleFromEnv, type GoogleSignIn } from "./google.js";
import type { EnvMailer } from "./mailer.js";
import { createPasskeys, type Passkeys } from "./passkeys.js";
import type { Sessions } from "./sessions.js";
import { createFlows, type Flows } from "./sessions-flows.js";

/** Removes what another part of XVOIS keeps for an account. It must be safe to run again after a failure. */
export type DeleteHook = (accountId: string) => Promise<void>;

/** All ways to sign in, put together from the environment. */
export interface SignIn {
  accounts: Accounts;
  sessions: Sessions;
  flows: Flows;
  /** What the page may offer. Nothing without `XVOIS_AUTH_SECRET`. */
  methods: { google: boolean; email: boolean };
  /** Each of these throws `CONFIG_ERROR` with the missing name when it is used without its settings. */
  codes(): EmailCodes;
  google(): GoogleSignIn;
  passkeys(): Passkeys;
  /** Grants and sites add their own clean-up here. They run in this order, before the account goes. */
  onDelete: DeleteHook[];
  /** Safe to repeat. When a hook fails the account stays, so the person can try again. */
  deleteAccount(accountId: string, currentSessionId: string): Promise<void>;
}

export interface SignInOptions {
  env: Record<string, string | undefined>;
  publicUrl: string;
  store: Store;
  accounts: Accounts;
  sessions: Sessions;
  mailer: EnvMailer;
  onDelete?: DeleteHook[];
  now?: () => number;
}

/** Throws only for a test setting on a real server. Missing settings show up when somebody signs in, not before. */
export function createSignIn(options: SignInOptions): SignIn {
  const { env, publicUrl, store, accounts, sessions, mailer, now } = options;
  const flows = createFlows({ store, now });
  const google = createGoogleFromEnv(env, publicUrl, { flows, now });
  const passkeys = createPasskeys({ store, flows, publicUrl, now });
  const onDelete = options.onDelete ?? [];
  const secret = env.XVOIS_AUTH_SECRET?.trim();
  let codes: EmailCodes | undefined;

  let ready = true;
  try {
    checkAuthSecret(secret);
  } catch {
    ready = false;
  }

  return {
    accounts,
    sessions,
    flows,
    methods: { google: ready && google !== undefined, email: ready && mailer.configured },
    codes() {
      codes ??= createEmailCodes({ store, secret: checkAuthSecret(secret), mailer, now });
      return codes;
    },
    google() {
      checkAuthSecret(secret);
      if (!google) throw new XvoisError("CONFIG_ERROR", "Google sign-in needs XVOIS_GOOGLE_CLIENT_ID and XVOIS_GOOGLE_CLIENT_SECRET.");
      return google;
    },
    passkeys() {
      checkAuthSecret(secret);
      return passkeys;
    },
    onDelete,
    async deleteAccount(accountId, currentSessionId) {
      // Other devices go first, so that none of them adds something while the hooks run.
      await sessions.endAll(accountId, currentSessionId);
      for (const hook of onDelete) await hook(accountId);
      await accounts.remove(accountId);
      await sessions.endAll(accountId);
    },
  };
}
