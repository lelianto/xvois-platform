import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { browserSupportsWebAuthn, startAuthentication, startRegistration } from "@simplewebauthn/browser";
import type { Account } from "@xvois/identity/contract";
import { ApiError, api, errorText } from "@/lib/api-client";

export interface Passkey {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt?: string;
}

export const passkeysWork = () => browserSupportsWebAuthn();

export async function signInWithPasskey(): Promise<Account> {
  const optionsJSON = await api<PublicKeyCredentialRequestOptionsJSON>("/api/auth/passkey/options", { method: "POST", body: {} });
  const response = await startAuthentication({ optionsJSON });
  return (await api<{ account: Account }>("/api/auth/passkey/verify", { method: "POST", body: { response } })).account;
}

export const passkeyOptions = () =>
  api<PublicKeyCredentialCreationOptionsJSON>("/api/account/passkeys/options", { method: "POST", body: {} });

export async function createPasskey(optionsJSON: PublicKeyCredentialCreationOptionsJSON, name: string): Promise<Passkey> {
  const response = await startRegistration({ optionsJSON });
  return (await api<{ passkey: Passkey }>("/api/account/passkeys", { method: "POST", body: { response, name } })).passkey;
}

/** The browser gives one vague error for "cancelled", "took too long" and "there is none", so the text covers all three. */
export function passkeyErrorText(error: unknown, task: "use" | "add"): string {
  if (error instanceof ApiError && error.problem === "OTHER_ACCOUNT") {
    return "This passkey belongs to another account. Use one of this account, or an email code.";
  }
  if (error instanceof ApiError) return errorText(error);
  if (error instanceof Error && "code" in error && error.code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED") {
    return "This device already has a passkey for your account. You can use it to sign in.";
  }
  return task === "use"
    ? "No passkey was used. Try again, or sign in another way."
    : "No passkey was added. Try again and follow the steps your device shows.";
}
