import {
  type Actor,
  type AuditLog,
  authorize,
  createCookies,
  type CurrentSession,
  isAllowed,
  localPath,
  passkeyAnswer,
  passkeyCreation,
  type SignIn,
  type SignedIn,
  type SystemActor,
} from "@xvois/identity";
import { XvoisError } from "@xvois/shared";
import { z } from "zod";
import { type Api, refuse } from "./api";
import { getPlatform } from "./platform";
import { logError } from "./log";

type Route = (request: Request) => Promise<Response>;
type RouteWithId = (request: Request, id: string) => Promise<Response>;

export interface AuthHttp {
  session: Route;
  emailStart: Route;
  emailVerify: Route;
  googleStart: Route;
  googleCallback: Route;
  passkeyOptions: Route;
  passkeyVerify: Route;
  signOut: Route;
  sessions: Route;
  endSession: RouteWithId;
  passkeys: Route;
  addPasskeyOptions: Route;
  addPasskey: Route;
  removePasskey: RouteWithId;
  activity: Route;
  deleteAccount: Route;
}

export interface AuthHttpOptions {
  publicUrl: string;
  api: Api;
  audit: AuditLog;
  signIn: SignIn;
  now?: () => number;
  /** Receives problems that the person only sees as "not available" or "did not work". */
  onError?: (error: unknown) => void;
}

type GoogleRedirectProblem = "GOOGLE_CANCELLED" | "GOOGLE_FAILED" | "EMAIL_NEEDS_CODE";
type Method = "email" | "google" | "passkey";
type GoogleLink = { subject: string; email: string; name?: string };

const CODE_COOKIE = "xvois_code";
const GOOGLE_COOKIE = "xvois_google";
const LINK_COOKIE = "xvois_google_link";
const PASSKEY_COOKIE = "xvois_passkey";
const LINK_FLOW = "google-link";
const FLOW_SECONDS = 600;
const HOME = "/account";
/** Attempts that belong to no account are recorded here. No person has this account id. */
const NOBODY: SystemActor = { kind: "system", accountId: "signed-out" };

const empty = z.strictObject({});
const emailBody = z.strictObject({ email: z.string().min(1).max(320) });
const codeBody = z.strictObject({
  email: z.string().min(1).max(320),
  code: z
    .string()
    .max(20)
    .transform((code) => code.replace(/\s/g, ""))
    .pipe(z.string().regex(/^\d{6}$/)),
});
const answerBody = z.strictObject({ response: passkeyAnswer });
const newPasskeyBody = z.strictObject({ response: passkeyCreation, name: z.string().max(200) });
const activityPosition = /^\d{13}-[0-9a-f]{12}$/;

export function createAuthHttp(options: AuthHttpOptions): AuthHttp {
  const { api, audit, signIn } = options;
  const { accounts, sessions, flows } = signIn;
  const origin = new URL(options.publicUrl).origin;
  const cookies = createCookies(options.publicUrl);
  const now = options.now ?? Date.now;
  const onError = options.onError ?? ((error: unknown) => logError("sign-in failed", error));

  /** Turns the errors of sign-in into answers of the plan. The guard of the api handles all others. */
  async function answer(work: () => Promise<object>): Promise<object> {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof XvoisError)) throw error;
      const { problem } = error.details;
      if (error.code === "VALIDATION_FAILED" && typeof problem === "string") return refuse(error.code, error.message, 422, { problem });
      if (error.code === "CONFIG_ERROR") {
        onError(error);
        return refuse("CONFIG_ERROR", "This way to sign in is not set up on this server.", 503);
      }
      throw error;
    }
  }

  const failed = (accountId: string | undefined, detail: string) =>
    audit.record({
      actor: accountId === undefined ? NOBODY : { kind: "system", accountId },
      action: "signin.failed",
      result: "failed",
      detail,
    });

  /** Opens a session, or confirms the one that is open. `signInWith...` made sure that both are the same account. */
  async function complete(
    request: Request,
    current: CurrentSession | undefined,
    accountId: string,
    method: Method,
    found: Pick<SignedIn, "created" | "linked"> = { created: false, linked: false },
  ) {
    const refreshed = current && (await sessions.refresh(request));
    const opened = refreshed ?? (await sessions.create(accountId, { userAgent: request.headers.get("user-agent") }));
    const { actor } = opened.current;
    await recordFound(actor, method, found);
    await audit.record({ actor, action: refreshed ? "session.refreshed" : "session.created", result: "ok", detail: method });
    return opened;
  }

  async function recordFound(actor: Actor, method: Method, { created, linked }: Pick<SignedIn, "created" | "linked">) {
    if (created) await audit.record({ actor, action: "account.created", result: "ok", detail: method });
    if (linked) await audit.record({ actor, action: "identity.linked", result: "ok", detail: "google" });
  }

  /** Risky steps need a sign-in from the last 10 minutes. */
  async function requireRecent({ actor }: CurrentSession, action: string, target?: string): Promise<void> {
    try {
      authorize(actor, "account.manage", { now: now() });
    } catch (error) {
      const detail = error instanceof XvoisError ? error.code : "FORBIDDEN";
      await audit.record({ actor, action, result: "refused", detail, ...(target ? { target } : {}) });
      throw error;
    }
  }

  function redirect(path: string, setCookies: string[]): Response {
    return withCookies(
      new Response(null, { status: 303, headers: { Location: `${origin}${path}`, "Cache-Control": "no-store" } }),
      setCookies,
    );
  }
  function toSignIn(problem: GoogleRedirectProblem, next: string | undefined, setCookies: string[]): Response {
    return redirect(`/signin?${new URLSearchParams({ problem, ...(next ? { next } : {}) })}`, setCookies);
  }

  return {
    session: api.open({}, async ({ request }) => {
      const current = await sessions.read(request);
      return {
        ...(current ? { account: current.account } : {}),
        recent: current !== undefined && isAllowed(current.actor, "account.manage", { now: now() }),
        methods: signIn.methods,
      };
    }),

    emailStart: api.open({ body: emailBody }, ({ request, body, client }) =>
      answer(async () => {
        const codes = signIn.codes();
        if (!signIn.methods.email) throw new XvoisError("CONFIG_ERROR", "Sign-in by email needs a mail service.");
        const current = await sessions.read(request);
        const own = current !== undefined && current.account.email === body.email.trim().toLowerCase();
        const previous = cookies.read(request, CODE_COOKIE);
        try {
          const token = await codes.start({
            email: body.email,
            client,
            ...(own ? { accountId: current.account.id } : {}),
            ...(previous ? { previous } : {}),
          });
          return json({ sent: true }, [cookies.set(CODE_COOKIE, token, FLOW_SECONDS)]);
        } catch (error) {
          if (!(error instanceof XvoisError)) throw error;
          if (error.code === "RATE_LIMITED" && error.details.first === true) await failed(undefined, "CODE_LIMIT");
          if (error.code !== "ACTION_FAILED") throw error;
          onError(error);
          return refuse("ACTION_FAILED", "The email could not be sent. Check the address, or try again in a few minutes.", 503);
        }
      }),
    ),

    emailVerify: api.open({ body: codeBody }, ({ request, body }) =>
      answer(async () => {
        const codes = signIn.codes();
        const current = await sessions.read(request);
        let email: string;
        try {
          email = await codes.verify({ ...body, token: cookies.read(request, CODE_COOKIE) });
        } catch (error) {
          if (error instanceof XvoisError && error.details.counted === true) {
            await failed(await accounts.findIdByEmail(body.email), String(error.details.problem));
          }
          throw error;
        }
        // A Google sign-in of this browser may have waited for the proof of exactly this address.
        const link = await flows.take<GoogleLink>(LINK_FLOW, cookies.read(request, LINK_COOKIE));
        const waiting = link?.email === email ? { googleSubject: link.subject, ...(link.name ? { name: link.name } : {}) } : {};
        const found = await expectSame(current, (expect) => accounts.signInWithEmail(email, { ...expect, ...waiting }));
        const opened = await complete(request, current, found.account.id, "email", found);
        return json({ account: opened.current.account }, [opened.cookie, cookies.clear(CODE_COOKIE), cookies.clear(LINK_COOKIE)]);
      }),
    ),

    googleStart: api.open({}, async ({ request }) => {
      const next = localPath(new URL(request.url).searchParams.get("next"), options.publicUrl);
      try {
        const { url, token } = await signIn.google().start(next);
        const headers = { Location: url, "Cache-Control": "no-store" };
        return withCookies(new Response(null, { status: 303, headers }), [cookies.set(GOOGLE_COOKIE, token, FLOW_SECONDS)]);
      } catch (error) {
        onError(error);
        return toSignIn("GOOGLE_FAILED", next, []);
      }
    }),

    googleCallback: api.open({}, async ({ request }) => {
      const used = cookies.clear(GOOGLE_COOKIE);
      let next: string | undefined;
      let current: CurrentSession | undefined;
      try {
        const google = signIn.google();
        const params = new URL(request.url).searchParams;
        const result = await google.finish({ params, token: cookies.read(request, GOOGLE_COOKIE) });
        next = result.next;
        current = await sessions.read(request);
        const { profile } = result;
        const found = await expectSame(current, (expect) => accounts.signInWithGoogle(profile, expect));
        if (!found) {
          await failed(undefined, "EMAIL_NEEDS_CODE");
          if (!result.emailVerified) return toSignIn("EMAIL_NEEDS_CODE", next, [used]);
          const { subject, email, name } = profile;
          const link: GoogleLink = { subject, email, ...(name ? { name } : {}) };
          const token = await flows.start(LINK_FLOW, link, { ttlMs: FLOW_SECONDS * 1000 });
          return toSignIn("EMAIL_NEEDS_CODE", next, [used, cookies.set(LINK_COOKIE, token, FLOW_SECONDS)]);
        }
        if (current) {
          // Google often answers without asking the person, so this does not count as a new proof for risky steps.
          await recordFound(current.actor, "google", found);
          return redirect(next ?? HOME, [used]);
        }
        const opened = await complete(request, undefined, found.account.id, "google", found);
        return redirect(next ?? HOME, [used, opened.cookie]);
      } catch (error) {
        const details = error instanceof XvoisError ? error.details : {};
        if (typeof details.next === "string") next = details.next;
        const cancelled = details.problem === "GOOGLE_CANCELLED";
        if (!cancelled && details.problem !== "OTHER_ACCOUNT") onError(error);
        // Without a started sign-in anybody can open this address, so it does not get a line in the log.
        if (details.problem !== "OTHER_ACCOUNT" && details.started !== false)
          await failed(undefined, cancelled ? "GOOGLE_CANCELLED" : "GOOGLE_FAILED");
        return toSignIn(cancelled ? "GOOGLE_CANCELLED" : "GOOGLE_FAILED", next, [used]);
      }
    }),

    passkeyOptions: api.open({ body: empty }, ({ request }) =>
      answer(async () => {
        const current = await sessions.read(request);
        const { options: ask, token } = await signIn.passkeys().startSignIn(current?.account.id);
        return json(ask, [cookies.set(PASSKEY_COOKIE, token, FLOW_SECONDS)]);
      }),
    ),

    passkeyVerify: api.open({ body: answerBody }, ({ request, body }) =>
      answer(async () => {
        const passkeys = signIn.passkeys();
        const current = await sessions.read(request);
        const token = cookies.read(request, PASSKEY_COOKIE);
        const { accountId } = await expectSame(current, (expect) =>
          passkeys.finishSignIn({ response: body.response, token, ...expect }),
        ).catch(async (error: unknown) => {
          if (error instanceof XvoisError && error.details.counted === true) {
            await failed(typeof error.details.accountId === "string" ? error.details.accountId : undefined, "PASSKEY_FAILED");
          }
          throw error;
        });
        const opened = await complete(request, current, accountId, "passkey");
        return json({ account: opened.current.account }, [opened.cookie, cookies.clear(PASSKEY_COOKIE)]);
      }),
    ),

    signOut: api.signedIn({ body: empty }, async ({ request, session }) => {
      await sessions.end(request);
      await audit.record({ actor: session.actor, action: "session.ended", target: session.actor.sessionId, result: "ok" });
      return json({ signedOut: true }, [sessions.clearCookie()]);
    }),

    sessions: api.signedIn({}, async ({ session }) => ({ sessions: await sessions.list(session.actor) })),

    endSession: (request, id) =>
      api.signedIn({}, async ({ session }) => {
        const { actor } = session;
        if (id === "others") {
          const ended = await sessions.endAll(actor.accountId, actor.sessionId);
          await audit.record({ actor, action: "session.ended", target: "others", result: "ok", detail: String(ended) });
          return { ended: true };
        }
        if (!(await sessions.endById(actor.accountId, id))) throw new XvoisError("NOT_FOUND", "This session has already ended.");
        await audit.record({ actor, action: "session.ended", target: id, result: "ok" });
        return json({ ended: true }, id === actor.sessionId ? [sessions.clearCookie()] : []);
      })(request),

    passkeys: api.signedIn({}, ({ session }) => answer(async () => ({ passkeys: await signIn.passkeys().list(session.account.id) }))),

    addPasskeyOptions: api.signedIn({ body: empty }, ({ session }) =>
      answer(async () => {
        await requireRecent(session, "passkey.added");
        const { options: ask, token } = await signIn.passkeys().startAdding(session.account);
        return json(ask, [cookies.set(PASSKEY_COOKIE, token, FLOW_SECONDS)]);
      }),
    ),

    addPasskey: api.signedIn({ body: newPasskeyBody }, ({ request, body, session: { account, actor }, session }) =>
      answer(async () => {
        await requireRecent(session, "passkey.added");
        const token = cookies.read(request, PASSKEY_COOKIE);
        const passkey = await signIn
          .passkeys()
          .finishAdding({ account, ...body, token })
          .catch(async (error: unknown) => {
            const detail = error instanceof XvoisError ? String(error.details.problem ?? error.code) : "ACTION_FAILED";
            await audit.record({ actor, action: "passkey.added", result: "failed", detail });
            throw error;
          });
        await audit.record({ actor, action: "passkey.added", target: passkey.id, result: "ok" });
        return json({ passkey }, [cookies.clear(PASSKEY_COOKIE)]);
      }),
    ),

    removePasskey: (request, id) =>
      api.signedIn({}, ({ session }) =>
        answer(async () => {
          const { account, actor } = session;
          const known = (await signIn.passkeys().list(account.id)).some((passkey) => passkey.id === id);
          await requireRecent(session, "passkey.removed", known ? id : undefined);
          if (!(await signIn.passkeys().remove(account.id, id))) throw new XvoisError("NOT_FOUND", "This passkey does not exist.");
          await audit.record({ actor, action: "passkey.removed", target: id, result: "ok" });
          return { removed: true };
        }),
      )(request),

    activity: api.signedIn({}, async ({ request, session }) => {
      const before = new URL(request.url).searchParams.get("before");
      if (before !== null && !activityPosition.test(before))
        throw new XvoisError("INVALID_ARGUMENTS", "This page of the activity does not exist.");
      return { entries: await audit.list(session.account.id, before === null ? {} : { before }) };
    }),

    deleteAccount: api.signedIn({}, async ({ session }) => {
      const { account, actor } = session;
      await requireRecent(session, "account.deleted");
      try {
        await signIn.deleteAccount(account.id, actor.sessionId);
      } catch (error) {
        await audit.record({ actor, action: "account.deleted", result: "failed" });
        throw error;
      }
      await audit.record({ actor, action: "account.deleted", result: "ok" });
      return json({ deleted: true }, [sessions.clearCookie()]);
    }),
  };

  /** While somebody is signed in, a proof counts for that account only. It never switches or joins accounts. */
  async function expectSame<T>(current: CurrentSession | undefined, work: (expect: { expect?: string }) => Promise<T>): Promise<T> {
    if (!current) return work({});
    try {
      return await work({ expect: current.account.id });
    } catch (error) {
      if (error instanceof XvoisError && error.details.problem === "OTHER_ACCOUNT") {
        await audit.record({ actor: current.actor, action: "signin.failed", result: "refused", detail: "OTHER_ACCOUNT" });
      }
      throw error;
    }
  }
}

function json(body: object, setCookies: string[]): Response {
  return withCookies(Response.json(body, { headers: { "Cache-Control": "no-store" } }), setCookies);
}

function withCookies(response: Response, setCookies: string[]): Response {
  for (const cookie of setCookies) response.headers.append("Set-Cookie", cookie);
  return response;
}

let shared: AuthHttp | undefined;

export function getAuthHttp(): AuthHttp {
  shared ??= createAuthHttp(getPlatform());
  return shared;
}
