import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { XvoisError } from "@xvois/shared";
import { normalizeEmail } from "./accounts-keys.js";
import type { Mail, Mailer } from "./contract.js";
import { refuseDevelopmentAid } from "./sessions-web.js";

const TIMEOUT_MS = 8_000;
const RETRY_DELAY_MS = 300;

export interface EnvMailer extends Mailer {
  /** False when nothing is set up. `send` then fails and names what is missing. */
  readonly configured: boolean;
}

export interface ApiMailerOptions {
  /** The https address of the mail provider that takes one email per POST request. */
  url: string;
  apiKey: string;
  /** An address of a domain that is verified at the mail provider, without a display name. */
  from: string;
  fetch?: typeof fetch;
  retryDelayMs?: number;
}

/**
 * Sends through the JSON API of a mail provider: a bearer key, and `from`, `to`, `subject`, `text` and `idempotency_key` in
 * the body. Its errors name a status and a code, never the address or the content.
 */
export function createApiMailer(options: ApiMailerOptions): Mailer {
  const send = options.fetch ?? fetch;

  /** Undefined when the provider took the mail. */
  async function attempt(body: string): Promise<{ reason: string; retry: boolean; status?: number; code?: string } | undefined> {
    let response: Response;
    let answer: unknown;
    try {
      response = await send(options.url, {
        method: "POST",
        headers: { authorization: `Bearer ${options.apiKey}`, "content-type": "application/json" },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      answer = await response.json().catch(() => undefined);
    } catch {
      // The error of the client may repeat the request, so it is not passed on.
      return { reason: "no answer", retry: true };
    }
    const { status } = response;
    if (status === 200 && (answer as { status?: unknown } | undefined)?.status === "validated") {
      return { reason: "a test key is set, so nothing is sent", retry: false, status };
    }
    if (response.ok) return undefined;
    const given = (answer as { error?: { code?: unknown } } | undefined)?.error?.code;
    const code = typeof given === "string" && /^[a-z_]{1,40}$/.test(given) ? given : undefined;
    return { reason: code ? `${status} ${code}` : String(status), retry: status >= 500, status, ...(code ? { code } : {}) };
  }

  return {
    async send(mail) {
      checkMail(mail);
      const { to, subject, text } = mail;
      // The provider sends one mail per key, so a second try cannot send it twice.
      const body = JSON.stringify({ from: options.from, to: [to], subject, text, idempotency_key: `xvois-${randomUUID()}` });
      let problem = await attempt(body);
      if (problem?.retry) {
        await new Promise((done) => setTimeout(done, options.retryDelayMs ?? RETRY_DELAY_MS));
        problem = await attempt(body);
      }
      if (!problem) return;
      const { reason, status, code } = problem;
      throw new XvoisError("ACTION_FAILED", `The mail provider did not take an email: ${reason}.`, { status, code });
    },
  };
}

/** Writes each mail as a JSON file, for tests that need to read a code. */
export function createFolderMailer(folder: string): Mailer {
  const directory = resolve(folder);
  return {
    async send(mail) {
      checkMail(mail);
      const { to, subject, text } = mail;
      const at = new Date();
      const name = `${String(at.getTime()).padStart(13, "0")}-${randomBytes(4).toString("hex")}`;
      await mkdir(directory, { recursive: true });
      // A reader must never see half a file.
      await writeFile(join(directory, `.${name}.tmp`), JSON.stringify({ to, subject, text, at: at.toISOString() }));
      await rename(join(directory, `.${name}.tmp`), join(directory, `${name}.json`));
    },
  };
}

/**
 * `XVOIS_MAIL_API_URL`, `XVOIS_MAIL_API_KEY` and `XVOIS_MAIL_FROM` send real mail. `XVOIS_MAIL_DIR` is for tests, and stops
 * a real server from starting. Without any of them the server starts, and only sending fails.
 */
export function createMailerFromEnv(env: Record<string, string | undefined>, publicUrl: string): EnvMailer {
  const folder = env.XVOIS_MAIL_DIR?.trim();
  if (folder) {
    refuseDevelopmentAid("XVOIS_MAIL_DIR", env, publicUrl);
    return { configured: true, ...createFolderMailer(folder) };
  }
  const url = providerAddress(env.XVOIS_MAIL_API_URL);
  const apiKey = env.XVOIS_MAIL_API_KEY?.trim();
  const from = senderAddress(env.XVOIS_MAIL_FROM);
  if (url && apiKey && from) return { configured: true, ...createApiMailer({ url, apiKey, from }) };
  const missing = [
    ...(url ? [] : ["XVOIS_MAIL_API_URL"]),
    ...(apiKey ? [] : ["XVOIS_MAIL_API_KEY"]),
    ...(from ? [] : ["XVOIS_MAIL_FROM"]),
  ].join(" and ");
  return {
    configured: false,
    async send() {
      throw new XvoisError("CONFIG_ERROR", `Email needs a valid ${missing}.`);
    },
  };
}

/** The key goes to this address, so it must be https and hold no key or name itself. */
function providerAddress(value: string | undefined): string | undefined {
  const text = value?.trim() ?? "";
  if (!URL.canParse(text)) return undefined;
  const url = new URL(text);
  return url.protocol === "https:" && !url.username && !url.password ? url.href : undefined;
}

function senderAddress(value: string | undefined): string | undefined {
  try {
    return normalizeEmail(value ?? "");
  } catch {
    return undefined;
  }
}

function checkMail({ to, subject, text }: Mail): void {
  normalizeEmail(to);
  if (!subject || subject.length > 998 || /[\r\n]/.test(subject)) {
    throw new XvoisError("INVALID_ARGUMENTS", "The subject of an email must be one line.");
  }
  if (!text || text.length > 100_000) throw new XvoisError("INVALID_ARGUMENTS", "An email needs a text of at most 100,000 characters.");
}
