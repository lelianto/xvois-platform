import { randomBytes } from "node:crypto";
import { XvoisError } from "@xvois/shared";
import type { Store, StoreTransaction } from "@xvois/store";
import { digest, normalizeEmail } from "./accounts-keys.js";
import type { Account } from "./contract.js";

export const ACCOUNTS = "accounts";
export const PASSKEYS = "passkeys";
const IDENTITIES = "identities";

export type IdentityProvider = "email" | "google";

/** The account and the ids of all records that lead to it, so they are removed together. */
export type AccountRecord = {
  id: string;
  email: string;
  name?: string;
  createdAt: string;
  identities: string[];
  passkeys: string[];
};

type IdentityRecord = { accountId: string; provider: IdentityProvider; subject: string; createdAt: string };

export interface Identity {
  id: string;
  provider: IdentityProvider;
  createdAt: string;
}

export interface GoogleProfile {
  /** Google's lasting id of the person. The address can change, this cannot. */
  subject: string;
  email: string;
  /** Google itself runs this mailbox or its domain, so its word is as good as a code. */
  authoritative: boolean;
  name?: string;
}

export interface SignedIn {
  account: Account;
  created: boolean;
  /** A Google identity was added to an account that existed. */
  linked: boolean;
}

interface Expect {
  /** The account that is signed in now. A proof for any other one is refused, and nothing is written. */
  expect?: string;
}

/**
 * People and the ways they prove who they are. Every account has exactly one proven address, its `email` identity. It can
 * be changed but not removed, because a code to that address is the way back in when everything else is lost.
 */
export interface Accounts {
  get(accountId: string): Promise<Account | undefined>;
  /** One read, whether or not the account exists, so the time of an answer gives nothing away. */
  findIdByEmail(email: string): Promise<string | undefined>;
  /** Call this only after a code proved the address. `googleSubject` waited for that proof and is added with it. */
  signInWithEmail(email: string, options?: Expect & { googleSubject?: string; name?: string }): Promise<SignedIn>;
  /** Undefined when the address needs a code first. */
  signInWithGoogle(profile: GoogleProfile, options?: Expect): Promise<SignedIn | undefined>;
  identities(accountId: string): Promise<Identity[]>;
  unlink(accountId: string, identityId: string): Promise<void>;
  /** Call this only after a code proved the new address. */
  changeEmail(accountId: string, email: string): Promise<Account>;
  /** Removes the account, its identities and its passkeys. Safe to repeat. */
  remove(accountId: string): Promise<void>;
}

const identityId = (provider: IdentityProvider, subject: string) => digest("identity", provider, subject);

export const toAccount = ({ id, email, name, createdAt }: AccountRecord): Account => ({ id, email, ...(name ? { name } : {}), createdAt });

export const otherAccount = () =>
  new XvoisError("CONFLICT", "This belongs to another account than the one you are signed in to. Sign out first.", {
    problem: "OTHER_ACCOUNT",
  });

function cleanName(name: string | undefined): string | undefined {
  return (
    name
      ?.replace(/[\p{C}\p{Z}]+/gu, " ")
      .trim()
      .slice(0, 100) || undefined
  );
}

export function createAccounts(options: { store: Store; now?: () => number }): Accounts {
  const { store } = options;
  const now = options.now ?? Date.now;

  /** Reading the identity records inside the transaction is what makes two first sign-ins end in one account. */
  function resolve(
    proof: { email: string; emailProven: boolean; googleSubject?: string; googleFirst: boolean; name?: string },
    expected: string | undefined,
  ): Promise<SignedIn | undefined> {
    const createdAt = new Date(now()).toISOString();
    const emailId = identityId("email", proof.email);
    const googleId = proof.googleSubject === undefined ? undefined : identityId("google", proof.googleSubject);
    return store.transaction(async (tx) => {
      const [byEmail, byGoogle] = await Promise.all([
        tx.get<IdentityRecord>(IDENTITIES, emailId),
        googleId ? tx.get<IdentityRecord>(IDENTITIES, googleId) : undefined,
      ]);
      const identity = proof.googleFirst && byGoogle ? byGoogle : proof.emailProven ? byEmail : undefined;
      if (!identity && !proof.emailProven) return undefined;
      const known = identity && (await tx.get<AccountRecord>(ACCOUNTS, identity.accountId));
      if (expected !== undefined && known?.id !== expected) throw otherAccount();

      const linkGoogle = googleId !== undefined && !byGoogle;
      const name = cleanName(proof.name);
      const account: AccountRecord = known ?? {
        id: randomBytes(16).toString("hex"),
        email: proof.email,
        ...(name ? { name } : {}),
        createdAt,
        identities: [emailId],
        passkeys: [],
      };
      if (!known) tx.set(IDENTITIES, emailId, identityRecord(account.id, "email", proof.email, createdAt));
      if (linkGoogle) {
        account.identities = [...account.identities, googleId];
        tx.set(IDENTITIES, googleId, identityRecord(account.id, "google", proof.googleSubject ?? "", createdAt));
      }
      if (!known || linkGoogle) tx.set(ACCOUNTS, account.id, account);
      return { account: toAccount(account), created: !known, linked: known !== undefined && linkGoogle };
    });
  }

  async function requireAccount(tx: StoreTransaction, accountId: string): Promise<AccountRecord> {
    const account = await tx.get<AccountRecord>(ACCOUNTS, accountId);
    if (!account) throw new XvoisError("NOT_FOUND", "This account does not exist.");
    return account;
  }

  return {
    async get(accountId) {
      const account = await store.get<AccountRecord>(ACCOUNTS, accountId);
      return account && toAccount(account);
    },

    findIdByEmail: async (email) => (await store.get<IdentityRecord>(IDENTITIES, identityId("email", normalizeEmail(email))))?.accountId,

    async signInWithEmail(email, { expect, googleSubject, name } = {}) {
      const proof = { email: normalizeEmail(email), emailProven: true, googleFirst: false };
      const result = await resolve({ ...proof, ...(googleSubject ? { googleSubject } : {}), ...(name ? { name } : {}) }, expect);
      return result as SignedIn;
    },

    signInWithGoogle({ subject, email, authoritative, name }, { expect } = {}) {
      const proof = { email: normalizeEmail(email), emailProven: authoritative, googleSubject: subject, googleFirst: true };
      return resolve({ ...proof, ...(name ? { name } : {}) }, expect);
    },

    async identities(accountId) {
      const account = await store.get<AccountRecord>(ACCOUNTS, accountId);
      const found = await Promise.all((account?.identities ?? []).map((id) => store.get<IdentityRecord>(IDENTITIES, id)));
      return (account?.identities ?? []).flatMap((id, index) => {
        const identity = found[index];
        return identity ? [{ id, provider: identity.provider, createdAt: identity.createdAt }] : [];
      });
    },

    unlink: (accountId, id) =>
      store.transaction(async (tx) => {
        const account = await requireAccount(tx, accountId);
        if (!account.identities.includes(id)) throw new XvoisError("NOT_FOUND", "This way to sign in is not part of the account.");
        if (id === identityId("email", account.email)) {
          throw new XvoisError("CONFLICT", "The email address is your way back in. Change it instead of removing it.");
        }
        tx.set(ACCOUNTS, accountId, { ...account, identities: account.identities.filter((other) => other !== id) });
        tx.delete(IDENTITIES, id);
      }),

    changeEmail(accountId, value) {
      const email = normalizeEmail(value);
      const nextId = identityId("email", email);
      return store.transaction(async (tx) => {
        const account = await requireAccount(tx, accountId);
        const oldId = identityId("email", account.email);
        if (nextId === oldId) return toAccount(account);
        if (await tx.get(IDENTITIES, nextId)) throw new XvoisError("CONFLICT", "Another account uses this email address.");
        const next = { ...account, email, identities: [nextId, ...account.identities.filter((id) => id !== oldId)] };
        tx.set(ACCOUNTS, accountId, next);
        tx.set(IDENTITIES, nextId, identityRecord(accountId, "email", email, new Date(now()).toISOString()));
        tx.delete(IDENTITIES, oldId);
        return toAccount(next);
      });
    },

    remove: (accountId) =>
      store.transaction(async (tx) => {
        const account = await tx.get<AccountRecord>(ACCOUNTS, accountId);
        if (!account) return;
        for (const id of account.identities) tx.delete(IDENTITIES, id);
        for (const id of account.passkeys) tx.delete(PASSKEYS, id);
        tx.delete(ACCOUNTS, accountId);
      }),
  };
}

const identityRecord = (accountId: string, provider: IdentityProvider, subject: string, createdAt: string): IdentityRecord => ({
  accountId,
  provider,
  subject,
  createdAt,
});
