import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { XvoisError } from "@xvois/shared";
import type { Store } from "@xvois/store";
import { z } from "zod";
import { ACCOUNTS, type AccountRecord, otherAccount, PASSKEYS } from "./accounts.js";
import { digest } from "./accounts-keys.js";
import type { Account } from "./contract.js";
import type { Flows } from "./sessions-flows.js";

export const PASSKEY_FLOW_MS = 5 * 60_000;
export const MAX_PASSKEYS = 10;
const ADD = "passkey-add";
const SIGN_IN = "passkey-sign-in";

const base64url = z.string().regex(/^[A-Za-z0-9_-]+$/);
const credential = {
  id: base64url.max(1_400),
  rawId: base64url.max(1_400),
  type: z.literal("public-key"),
  clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
};
/** What `startRegistration()` in the browser returns. Fields that are not needed are dropped. */
export const passkeyCreation = z.object({
  ...credential,
  response: z.object({
    clientDataJSON: base64url,
    attestationObject: base64url,
    transports: z.array(z.string().max(30)).max(10).optional(),
  }),
});
/** What `startAuthentication()` in the browser returns. */
export const passkeyAnswer = z.object({
  ...credential,
  response: z.object({
    clientDataJSON: base64url,
    authenticatorData: base64url,
    signature: base64url,
    userHandle: base64url.optional(),
  }),
});
export type PasskeyCreation = z.input<typeof passkeyCreation>;
export type PasskeyAnswer = z.input<typeof passkeyAnswer>;

/** Stored under a hash of the credential id, which can be longer than an id of the store may be. */
type PasskeyRecord = {
  accountId: string;
  credentialId: string;
  publicKey: string;
  counter: number;
  transports: string[];
  name: string;
  createdAt: string;
  lastUsedAt?: string;
};

export interface PasskeyInfo {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt?: string;
}

/**
 * Every refusal has the problem `PASSKEY_FAILED` and does not say more to the caller. For the audit log, `details.counted`
 * says that a challenge was used up, and `details.accountId` whose passkey it was.
 */
export interface Passkeys {
  startAdding(account: Account): Promise<{ options: PublicKeyCredentialCreationOptionsJSON; token: string }>;
  finishAdding(input: { account: Account; response: PasskeyCreation; name: string; token: string | undefined }): Promise<PasskeyInfo>;
  /** With an account, for a person who is signed in and confirms a step: only the passkeys of that account are asked for. */
  startSignIn(accountId?: string): Promise<{ options: PublicKeyCredentialRequestOptionsJSON; token: string }>;
  /** `expect` is the account that is signed in now. A passkey of another account is refused and stays unchanged. */
  finishSignIn(input: {
    response: PasskeyAnswer;
    token: string | undefined;
    expect?: string;
  }): Promise<{ accountId: string; passkeyId: string }>;
  list(accountId: string): Promise<PasskeyInfo[]>;
  /** False when this person has no such passkey. */
  remove(accountId: string, passkeyId: string): Promise<boolean>;
}

export function createPasskeys(options: { store: Store; flows: Flows; publicUrl: string; now?: () => number }): Passkeys {
  const { store, flows } = options;
  const now = options.now ?? Date.now;
  const { origin, hostname: rpID } = new URL(options.publicUrl);
  const isoNow = () => new Date(now()).toISOString();

  async function records(accountId: string): Promise<Array<{ id: string; passkey: PasskeyRecord }>> {
    const ids = (await store.get<AccountRecord>(ACCOUNTS, accountId))?.passkeys ?? [];
    const found = await Promise.all(ids.map((id) => store.get<PasskeyRecord>(PASSKEYS, id)));
    return ids.flatMap((id, index) => (found[index] ? [{ id, passkey: found[index] }] : []));
  }
  const describeKeys = async (accountId: string) =>
    (await records(accountId)).map(({ passkey }) => ({ id: passkey.credentialId, transports: passkey.transports }));

  return {
    async startAdding(account) {
      const request = await generateRegistrationOptions({
        rpName: "XVOIS",
        rpID,
        userID: new Uint8Array(Buffer.from(account.id)),
        userName: account.email,
        userDisplayName: account.name ?? account.email,
        timeout: PASSKEY_FLOW_MS,
        attestationType: "none",
        excludeCredentials: await describeKeys(account.id),
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
      });
      const token = await flows.start(ADD, { challenge: request.challenge, accountId: account.id }, { ttlMs: PASSKEY_FLOW_MS });
      return { options: request, token };
    },

    async finishAdding({ account, response, name, token }) {
      const flow = await flows.take<{ challenge: string; accountId: string }>(ADD, token);
      if (!flow || flow.accountId !== account.id) throw refusal({ counted: flow !== undefined });
      const checked = await verifyRegistrationResponse({
        response: passkeyCreation.parse(response),
        expectedChallenge: flow.challenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        requireUserVerification: true,
      }).catch(() => undefined);
      if (!checked?.verified) throw refusal({ counted: true });
      const { id: credentialId, publicKey, counter } = checked.registrationInfo.credential;
      const id = digest("passkey", credentialId);
      const passkey: PasskeyRecord = {
        accountId: account.id,
        credentialId,
        publicKey: Buffer.from(publicKey).toString("base64url"),
        counter,
        transports: response.response.transports ?? [],
        name: cleanName(name),
        createdAt: isoNow(),
      };
      await store.transaction(async (tx) => {
        const [owner, existing] = await Promise.all([tx.get<AccountRecord>(ACCOUNTS, account.id), tx.get(PASSKEYS, id)]);
        if (!owner) throw new XvoisError("NOT_FOUND", "This account does not exist.");
        if (existing) throw new XvoisError("CONFLICT", "This passkey is already in use.");
        if (owner.passkeys.length >= MAX_PASSKEYS) {
          throw new XvoisError("CONFLICT", `An account can have ${MAX_PASSKEYS} passkeys. Remove one first.`);
        }
        tx.set(PASSKEYS, id, passkey);
        tx.set(ACCOUNTS, owner.id, { ...owner, passkeys: [...owner.passkeys, id] });
      });
      return describe(id, passkey);
    },

    async startSignIn(accountId) {
      const allowed = accountId === undefined ? [] : await describeKeys(accountId);
      const request = await generateAuthenticationOptions({
        rpID,
        userVerification: "required",
        timeout: PASSKEY_FLOW_MS,
        ...(allowed.length > 0 ? { allowCredentials: allowed } : {}),
      });
      const token = await flows.start(SIGN_IN, { challenge: request.challenge }, { ttlMs: PASSKEY_FLOW_MS });
      return { options: request, token };
    },

    async finishSignIn({ response: input, token, expect }) {
      const response = passkeyAnswer.parse(input);
      const flow = await flows.take<{ challenge: string }>(SIGN_IN, token);
      if (!flow) throw refusal({ counted: false });
      const id = digest("passkey", response.id);
      const passkey = await store.get<PasskeyRecord>(PASSKEYS, id);
      if (!passkey) throw refusal({ counted: true });
      const { accountId } = passkey;
      const handle = response.response.userHandle;
      const namesOwner = handle === undefined ? expect !== undefined : Buffer.from(handle, "base64url").toString() === accountId;
      const checked = await verifyAuthenticationResponse({
        response,
        expectedChallenge: flow.challenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        requireUserVerification: true,
        credential: {
          id: passkey.credentialId,
          publicKey: new Uint8Array(Buffer.from(passkey.publicKey, "base64url")),
          counter: passkey.counter,
          transports: passkey.transports,
        },
      }).catch(() => undefined);
      if (!namesOwner || !checked?.verified) throw refusal({ counted: true, accountId });
      if (expect !== undefined && accountId !== expect) throw otherAccount();

      const { newCounter } = checked.authenticationInfo;
      const accepted = await store.transaction(async (tx) => {
        const latest = await tx.get<PasskeyRecord>(PASSKEYS, id);
        // Two copies of one key can answer at the same moment, so the counter is compared again here.
        if (!latest || ((newCounter > 0 || latest.counter > 0) && newCounter <= latest.counter)) return false;
        tx.set(PASSKEYS, id, { ...latest, counter: newCounter, lastUsedAt: isoNow() });
        return true;
      });
      if (!accepted) throw refusal({ counted: true, accountId });
      return { accountId, passkeyId: id };
    },

    list: async (accountId) => (await records(accountId)).map(({ id, passkey }) => describe(id, passkey)),

    remove: (accountId, passkeyId) =>
      store.transaction(async (tx) => {
        const account = await tx.get<AccountRecord>(ACCOUNTS, accountId);
        if (!account?.passkeys.includes(passkeyId)) return false;
        tx.set(ACCOUNTS, accountId, { ...account, passkeys: account.passkeys.filter((id) => id !== passkeyId) });
        tx.delete(PASSKEYS, passkeyId);
        return true;
      }),
  };
}

const describe = (id: string, { name, createdAt, lastUsedAt }: PasskeyRecord): PasskeyInfo => ({
  id,
  name,
  createdAt,
  ...(lastUsedAt ? { lastUsedAt } : {}),
});

const cleanName = (name: string) =>
  name
    .replace(/[\p{C}\p{Z}]+/gu, " ")
    .trim()
    .slice(0, 60) || "Passkey";

const refusal = (details: { counted: boolean; accountId?: string }) =>
  new XvoisError("VALIDATION_FAILED", "This passkey did not work. Try again, or use another way to sign in.", {
    problem: "PASSKEY_FAILED",
    ...details,
  });
