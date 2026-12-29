import { createHmac, randomInt } from "node:crypto";
import { XvoisError } from "@xvois/shared";
import type { Store } from "@xvois/store";
import { digest, expiresOn, isToken, normalizeEmail, randomToken, sameText } from "./accounts-keys.js";
import type { Mailer } from "./contract.js";
import { takeFromLimits } from "./email-codes-limits.js";

const HOUR_MS = 3_600_000;
export const CODE_TTL_MS = 10 * 60_000;
export const CODE_TRIES = 5;
const MIN_SECRET_LENGTH = 32;
const CODES = "email_codes";

/** With 5 tries a code, one address gets at most 75 guesses a day out of a million. */
const PER_ADDRESS_HOUR = 5;
const PER_ADDRESS_DAY = 15;
const PER_CLIENT_HOUR = 30;

type CodeRecord = { proof: string; tries: number; expiresAt: number; expiresOn: string };

export type CodeProblem = "CODE_WRONG" | "CODE_EXPIRED" | "TOO_MANY_TRIES";
const MESSAGES: Record<CodeProblem, string> = {
  CODE_WRONG: "This code is not right. Check the newest email from XVOIS.",
  CODE_EXPIRED: "This code does not work any more, or it was asked for in another browser. Ask for a new one.",
  TOO_MANY_TRIES: "This code was wrong too many times. Ask for a new one.",
};

export interface EmailCodes {
  /**
   * Mails a code and returns the value for the cookie of this browser. `accountId` is the signed-in owner of the address:
   * that person has an own limit, which strangers cannot use up. `previous` is the cookie of an earlier code.
   */
  start(input: { email: string; client: string; accountId?: string; previous?: string }): Promise<string>;
  /**
   * Returns the proven address. Otherwise `VALIDATION_FAILED` with `details.problem`. `details.counted` says that this
   * request used up a try, so it is worth a line in the audit log.
   */
  verify(input: { email: string; code: string; token: string | undefined }): Promise<string>;
}

export function checkAuthSecret(secret: string | undefined): string {
  if (secret && secret.length >= MIN_SECRET_LENGTH) return secret;
  throw new XvoisError("CONFIG_ERROR", `Sign-in needs XVOIS_AUTH_SECRET with at least ${MIN_SECRET_LENGTH} characters.`);
}

export function createEmailCodes(options: { store: Store; secret: string; mailer: Mailer; now?: () => number }): EmailCodes {
  const { store, mailer } = options;
  const secret = checkAuthSecret(options.secret);
  const now = options.now ?? Date.now;
  /** Without the secret, a copy of the database gives neither the codes nor the addresses. */
  const seal = (...parts: string[]) => createHmac("sha256", secret).update(JSON.stringify(parts)).digest("hex");
  const keyOf = (token: string) => digest("email-code", token);

  return {
    async start({ email: input, client, accountId, previous }) {
      const email = normalizeEmail(input);
      const address = accountId === undefined ? seal("address", email) : seal("account", accountId);
      await takeFromLimits(
        store,
        [
          { key: address, max: PER_ADDRESS_HOUR, windowMs: HOUR_MS },
          { key: address, max: PER_ADDRESS_DAY, windowMs: 24 * HOUR_MS },
          { key: seal("client", client), max: PER_CLIENT_HOUR, windowMs: HOUR_MS },
        ],
        now(),
      );
      const token = randomToken();
      const code = String(randomInt(1_000_000)).padStart(6, "0");
      const expiresAt = now() + CODE_TTL_MS;
      const record: CodeRecord = { proof: seal("code", token, email, code), tries: 0, expiresAt, expiresOn: expiresOn(expiresAt) };
      await store.transaction(async (tx) => {
        if (isToken(previous)) tx.delete(CODES, keyOf(previous));
        tx.set(CODES, keyOf(token), record);
      });
      await mailer.send({ to: email, subject: "Your code for XVOIS", text: codeMail(code) });
      return token;
    },

    async verify({ email: input, code, token }) {
      const email = normalizeEmail(input);
      if (!isToken(token)) throw refusal("CODE_EXPIRED", false);
      const proof = seal("code", token, email, code);
      const result = await store.transaction(async (tx): Promise<{ problem: CodeProblem; counted: boolean } | undefined> => {
        const record = await tx.get<CodeRecord>(CODES, keyOf(token));
        if (!record || record.expiresAt <= now()) return { problem: "CODE_EXPIRED", counted: false };
        if (record.tries >= CODE_TRIES) return { problem: "TOO_MANY_TRIES", counted: false };
        if (sameText(record.proof, proof)) {
          tx.delete(CODES, keyOf(token));
          return undefined;
        }
        const tries = record.tries + 1;
        tx.set(CODES, keyOf(token), { ...record, tries });
        return { problem: tries >= CODE_TRIES ? "TOO_MANY_TRIES" : "CODE_WRONG", counted: true };
      });
      if (result) throw refusal(result.problem, result.counted);
      return email;
    },
  };
}

const refusal = (problem: CodeProblem, counted: boolean) => new XvoisError("VALIDATION_FAILED", MESSAGES[problem], { problem, counted });

const codeMail = (code: string) => `Your code for XVOIS is ${code}

Enter it in the browser where you asked for it. It works once, for 10 minutes.

Give this code to nobody. XVOIS never asks for it by phone, chat or email. If you did not ask for it, you can ignore this
email. Nobody can sign in without the code.
`;
