import {
  createAccounts,
  createAuditLog,
  createSessions,
  createSignIn,
  type DeleteHook,
  type Mail,
  removeExpiredSignInData,
} from "@xvois/identity";
import { XvoisError } from "@xvois/shared";
import { MemoryStore } from "@xvois/store";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createAuthenticator } from "../../../../packages/identity/test/fake-authenticator.js";
import { type FakeGoogle, startFakeGoogle } from "../../../../packages/identity/test/fake-google.js";
import { createApi } from "../../lib/server/api.js";
import { type AuthHttp, createAuthHttp } from "../../lib/server/auth-http.js";

const ORIGIN = "http://localhost:3000";
const MINUTE = 60_000;
const email = "ana@shop.example";
const client = { clientId: "xvois-client", clientSecret: "xvois-client-secret" };
const SECRET = "test-secret-for-codes-0123456789-abcdef";
let fake: FakeGoogle;

beforeAll(async () => {
  fake = await startFakeGoogle(client);
});
afterAll(() => fake.close());
beforeEach(() => {
  fake.person = { sub: "google-ana", email: "ana@gmail.com", email_verified: true, name: "Ana" };
  fake.cancel = false;
  fake.claims = (claims) => claims;
});

interface Setup {
  env?: Record<string, string>;
  mail?: boolean;
  sendFails?: boolean;
  onDelete?: DeleteHook[];
}

function setup(options: Setup = {}) {
  const store = new MemoryStore();
  const clock = { ahead: 0 };
  const now = () => Date.now() + clock.ahead;
  const mails: Mail[] = [];
  const errors: unknown[] = [];
  const mailer = {
    configured: options.mail ?? true,
    async send(mail: Mail) {
      if (options.sendFails) throw new XvoisError("ACTION_FAILED", "AcmeMail did not take an email: 503.");
      mails.push(mail);
    },
  };
  const env = options.env ?? {
    XVOIS_AUTH_SECRET: SECRET,
    XVOIS_GOOGLE_CLIENT_ID: client.clientId,
    XVOIS_GOOGLE_CLIENT_SECRET: client.clientSecret,
    XVOIS_GOOGLE_ISSUER: fake.issuer,
  };
  const accounts = createAccounts({ store, now });
  const sessions = createSessions({ store, accounts, publicUrl: ORIGIN, now });
  const audit = createAuditLog({ store, now });
  const signIn = createSignIn({ env, publicUrl: ORIGIN, store, accounts, sessions, mailer, now, onDelete: options.onDelete });
  const onError = (error: unknown) => errors.push(error);
  const api = createApi({ publicUrl: ORIGIN, sessions, now, onError, perClient: 1_000 });
  const http = createAuthHttp({ publicUrl: ORIGIN, api, audit, signIn, now, onError });
  const lastCode = () => /\b\d{6}\b/.exec(mails.at(-1)?.text ?? "")?.[0] ?? "";
  // Sorted by name, because entries of the same millisecond have no order.
  const events = async (accountId: string) =>
    (await audit.list(accountId)).map(({ action, result, detail }) => [action, result, detail].filter(Boolean).join(" ")).sort();
  return { store, clock, mails, errors, audit, accounts, sessions, http, lastCode, events, browser: () => new Browser(http) };
}

/** Keeps cookies like a browser does. */
class Browser {
  cookies = new Map<string, string>();
  constructor(private readonly http: AuthHttp) {}

  request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Request {
    return new Request(new URL(path, ORIGIN), {
      method,
      headers: {
        ...(method === "GET" ? {} : { origin: ORIGIN }),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(this.cookies.size ? { cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ") } : {}),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  async keep(answer: Promise<Response>): Promise<Response> {
    const response = await answer;
    for (const line of response.headers.getSetCookie()) {
      const [, name = "", value = ""] = /^([^=]+)=([^;]*)/.exec(line) ?? [];
      if (value) this.cookies.set(name, value);
      else this.cookies.delete(name);
    }
    return response;
  }
  // biome-ignore format: one line per route is easier to read
  readonly calls = {
    get: (route: "session" | "sessions" | "passkeys" | "activity", path = "/") => this.keep(this.http[route](this.request("GET", path))),
    post: (route: "emailStart" | "emailVerify" | "passkeyOptions" | "passkeyVerify" | "signOut" | "addPasskeyOptions" | "addPasskey", body: unknown = {}) => this.keep(this.http[route](this.request("POST", "/", body))),
    delete: (route: "endSession" | "removePasskey", id: string) => this.keep(this.http[route](this.request("DELETE", "/"), id)),
    deleteAccount: () => this.keep(this.http.deleteAccount(this.request("DELETE", "/"))),
  };

  async signInByCode(lastCode: () => string, address = email): Promise<Response> {
    await this.calls.post("emailStart", { email: address });
    return this.calls.post("emailVerify", { email: address, code: lastCode() });
  }
  /** Presses the Google button and follows every redirect up to the callback. */
  async toGoogle(next?: string): Promise<string> {
    const started = await this.keep(
      this.http.googleStart(this.request("GET", `/x${next === undefined ? "" : `?next=${encodeURIComponent(next)}`}`)),
    );
    const google = await fetch(started.headers.get("location") ?? "", { redirect: "manual" });
    return google.headers.get("location") ?? "";
  }
  async back(url: string): Promise<string> {
    const response = await this.keep(this.http.googleCallback(this.request("GET", url)));
    expect(response.status).toBe(303);
    return (response.headers.get("location") ?? "").replace(ORIGIN, "");
  }
  signInByGoogle = async (next?: string) => this.back(await this.toGoogle(next));

  async account(): Promise<{ id: string; email: string } | undefined> {
    return ((await (await this.calls.get("session")).json()) as { account?: { id: string; email: string } }).account;
  }
  async addPasskey(authenticator = createAuthenticator({ origin: ORIGIN, rpId: "localhost" })) {
    const ask = (await (await this.calls.post("addPasskeyOptions")).json()) as { challenge: string; user: { id: string } };
    const response = await this.calls.post("addPasskey", { response: authenticator.create(ask), name: "Laptop" });
    expect(response.status).toBe(200);
    return { authenticator, id: ((await response.json()) as { passkey: { id: string } }).passkey.id };
  }
  async usePasskey(authenticator: ReturnType<typeof createAuthenticator>): Promise<Response> {
    const ask = (await (await this.calls.post("passkeyOptions")).json()) as { challenge: string };
    return this.calls.post("passkeyVerify", { response: authenticator.get(ask) });
  }
}

async function problem(response: Response): Promise<unknown[]> {
  const { error } = (await response.json()) as { error: { code: string; problem?: string } };
  return [response.status, error.code, ...(error.problem ? [error.problem] : [])];
}

describe("signing in with a code", () => {
  it("makes an account, keeps it for the next time, and shows who is signed in", async () => {
    const { browser, lastCode, mails, events } = setup();
    const ana = browser();
    expect(await (await ana.calls.get("session")).json()).toEqual({ recent: false, methods: { google: true, email: true } });
    const response = await ana.signInByCode(lastCode);
    const { account } = (await response.json()) as { account: { id: string } };
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await (await ana.calls.get("session")).json()).toMatchObject({ account: { id: account.id, email }, recent: true });
    expect([...ana.cookies.keys()]).toEqual(["xvois_session"]);

    const phone = browser();
    expect(((await (await phone.signInByCode(lastCode, " Ana@Shop.example ")).json()) as { account: object }).account).toEqual(account);
    expect(await events(account.id)).toEqual(["account.created ok email", "session.created ok email", "session.created ok email"]);
    expect(mails).toHaveLength(2);
  });

  it("answers the same for a known and for a new address", async () => {
    const { browser, lastCode } = setup();
    await browser().signInByCode(lastCode);
    const [known, fresh] = await Promise.all([email, "new@shop.example"].map((to) => browser().calls.post("emailStart", { email: to })));
    expect([known?.status, await known?.json()]).toEqual([200, { sent: true }]);
    expect([fresh?.status, await fresh?.json()]).toEqual([200, { sent: true }]);
    const names = (response?: Response) => response?.headers.getSetCookie().map((line) => line.replace(/=[^;]+/, "="));
    expect(names(known)).toEqual(names(fresh));
  });

  it("stops guessing in parallel after five tries, also with the right code", async () => {
    const { browser, lastCode, accounts, events, store } = setup();
    const { account } = await accounts.signInWithEmail(email);
    const eve = browser();
    await eve.calls.post("emailStart", { email });
    const right = lastCode();
    const guesses = Array.from({ length: 100 }, (_, i) => String((Number(right) + i + 1) % 1_000_000).padStart(6, "0"));
    const results = await Promise.all(
      guesses.map(async (code) => (await problem(await eve.calls.post("emailVerify", { email, code }))).at(-1)),
    );
    expect(results.filter((result) => result === "CODE_WRONG")).toHaveLength(4);
    expect(await problem(await eve.calls.post("emailVerify", { email, code: right }))).toEqual([
      422,
      "VALIDATION_FAILED",
      "TOO_MANY_TRIES",
    ]);
    expect(await eve.account()).toBeUndefined();
    expect(await store.list("sessions")).toEqual([]);
    // The person can see it, and it is five lines, not a hundred.
    expect(await events(account.id)).toEqual([...Array(4).fill("signin.failed failed CODE_WRONG"), "signin.failed failed TOO_MANY_TRIES"]);
  });

  it("refuses a code that was used, that is old, or that another browser asked for", async () => {
    const { browser, lastCode, clock } = setup();
    const ana = browser();
    await ana.signInByCode(lastCode);
    const eve = browser();
    expect(await problem(await eve.calls.post("emailVerify", { email, code: lastCode() }))).toEqual([
      422,
      "VALIDATION_FAILED",
      "CODE_EXPIRED",
    ]);
    const other = browser();
    await other.calls.post("emailStart", { email });
    const cookies = new Map(other.cookies);
    expect((await other.calls.post("emailVerify", { email, code: lastCode() })).status).toBe(200);
    other.cookies = cookies;
    expect(await problem(await other.calls.post("emailVerify", { email, code: lastCode() }))).toEqual([
      422,
      "VALIDATION_FAILED",
      "CODE_EXPIRED",
    ]);
    const late = browser();
    await late.calls.post("emailStart", { email });
    clock.ahead += 10 * MINUTE;
    expect(await problem(await late.calls.post("emailVerify", { email, code: lastCode() }))).toEqual([
      422,
      "VALIDATION_FAILED",
      "CODE_EXPIRED",
    ]);
  });

  it("limits the codes for one address", async () => {
    const { browser, mails, events } = setup();
    for (let i = 0; i < 5; i += 1) await browser().calls.post("emailStart", { email });
    expect(await problem(await browser().calls.post("emailStart", { email }))).toEqual([429, "RATE_LIMITED"]);
    expect(await problem(await browser().calls.post("emailStart", { email }))).toEqual([429, "RATE_LIMITED"]);
    expect(mails).toHaveLength(5);
    expect(await events("signed-out")).toEqual(["signin.failed failed CODE_LIMIT"]);
  });

  it("explains a bad address, and a mail that could not be sent", async () => {
    expect(await problem(await setup().browser().calls.post("emailStart", { email: "ana" }))).toEqual([400, "INVALID_ARGUMENTS"]);
    const { browser, errors } = setup({ sendFails: true });
    expect(await problem(await browser().calls.post("emailStart", { email }))).toEqual([503, "ACTION_FAILED"]);
    expect(errors).toHaveLength(1);
  });
});

describe("sessions", () => {
  it("always gives a new value, so a planted cookie is worth nothing", async () => {
    const { browser, lastCode } = setup();
    const victim = browser();
    const planted = "A".repeat(43);
    victim.cookies.set("xvois_session", planted);
    await victim.signInByCode(lastCode);
    expect(victim.cookies.get("xvois_session")).not.toBe(planted);
    const eve = browser();
    eve.cookies.set("xvois_session", planted);
    expect(await eve.account()).toBeUndefined();
  });

  it("does not move a victim into the account of an attacker who planted a real session", async () => {
    const { browser, lastCode } = setup();
    const eve = browser();
    await eve.signInByCode(lastCode, "eve@shop.example");
    const victim = browser();
    victim.cookies = new Map(eve.cookies);
    expect(await problem(await victim.signInByCode(lastCode))).toEqual([409, "CONFLICT", "OTHER_ACCOUNT"]);
    expect((await eve.account())?.email).toBe("eve@shop.example");
  });

  it("asks for a new proof after 10 minutes, and a code of the same person is one", async () => {
    const { browser, lastCode, clock, events } = setup();
    const ana = browser();
    await ana.signInByCode(lastCode);
    const old = new Map(ana.cookies);
    clock.ahead += 11 * MINUTE;
    expect(await (await ana.calls.get("session")).json()).toMatchObject({ account: { email }, recent: false });
    for (const response of [ana.calls.post("addPasskeyOptions"), ana.calls.post("addPasskey", passkeyShape), ana.calls.deleteAccount()]) {
      expect(await problem(await response)).toEqual([403, "STEP_UP_REQUIRED"]);
    }
    expect((await ana.signInByCode(lastCode)).status).toBe(200);
    expect(await (await ana.calls.get("session")).json()).toMatchObject({ recent: true });
    expect(((await (await ana.calls.get("sessions")).json()) as { sessions: unknown[] }).sessions).toHaveLength(1);
    const thief = browser();
    thief.cookies = old;
    expect(await thief.account()).toBeUndefined();
    const accountId = (await ana.account())?.id ?? "";
    expect(await events(accountId)).toEqual(
      expect.arrayContaining([
        "passkey.added refused STEP_UP_REQUIRED",
        "account.deleted refused STEP_UP_REQUIRED",
        "session.refreshed ok email",
      ]),
    );
  });

  it("keeps the accounts apart when someone proves another address while signed in", async () => {
    const { browser, lastCode, store, events } = setup();
    const ana = browser();
    await ana.signInByCode(lastCode);
    const before = await ana.account();
    expect(await problem(await ana.signInByCode(lastCode, "budi@shop.example"))).toEqual([409, "CONFLICT", "OTHER_ACCOUNT"]);
    expect(await ana.account()).toEqual(before);
    expect(await store.list("accounts")).toHaveLength(1);
    expect(await events(before?.id ?? "")).toContain("signin.failed refused OTHER_ACCOUNT");
  });

  it("lists devices, ends one, ends all others, and signs out", async () => {
    const { browser, lastCode } = setup();
    const [ana, phone, tablet] = [browser(), browser(), browser()];
    for (const device of [ana, phone, tablet]) await device.signInByCode(lastCode);
    const list = async () =>
      ((await (await ana.calls.get("sessions")).json()) as { sessions: Array<{ id: string; current: boolean }> }).sessions;
    const sessions = await list();
    expect(sessions).toHaveLength(3);
    expect(sessions.filter(({ current }) => current)).toHaveLength(1);
    for (const value of ana.cookies.values()) expect(JSON.stringify(sessions)).not.toContain(value);

    const eve = browser();
    await eve.signInByCode(lastCode, "eve@shop.example");
    const own = sessions.find(({ current }) => current)?.id ?? "";
    expect(await problem(await eve.calls.delete("endSession", own))).toEqual([404, "NOT_FOUND"]);

    const other = sessions.find(({ current }) => !current)?.id ?? "";
    expect(await (await ana.calls.delete("endSession", other)).json()).toEqual({ ended: true });
    expect(await list()).toHaveLength(2);
    expect(await (await ana.calls.delete("endSession", "others")).json()).toEqual({ ended: true });
    expect([await phone.account(), await tablet.account()]).toEqual([undefined, undefined]);
    const stolen = new Map(ana.cookies);
    expect(await (await ana.calls.post("signOut")).json()).toEqual({ signedOut: true });
    expect(ana.cookies.size).toBe(0);
    ana.cookies = stolen;
    expect(await problem(await ana.calls.get("sessions"))).toEqual([401, "UNAUTHENTICATED"]);
    expect(await eve.account()).toBeDefined();
  });

  it("shows a person only the own activity, page by page", async () => {
    const { browser, lastCode, clock } = setup();
    const ana = browser();
    await ana.signInByCode(lastCode);
    clock.ahead += 1_000;
    await ana.addPasskey();
    await browser().signInByCode(lastCode, "eve@shop.example");
    const read = async (path?: string) =>
      ((await (await ana.calls.get("activity", path)).json()) as { entries: Array<{ id: string; action: string }> }).entries;
    const all = await read();
    expect(all.map(({ action }) => action)).toEqual(expect.arrayContaining(["passkey.added", "session.created", "account.created"]));
    expect(all).toHaveLength(3);
    expect(await read(`/?before=${all[0]?.id}`)).toEqual(all.slice(1));
    expect(await problem(await ana.calls.get("activity", "/?before=../x"))).toEqual([400, "INVALID_ARGUMENTS"]);
  });
});

describe("signing in with Google", () => {
  it("signs in, returns to the page, and keeps the address and the name", async () => {
    const { browser, events } = setup();
    const ana = browser();
    expect(await ana.signInByGoogle("/sites?new=1")).toBe("/sites?new=1");
    const account = await ana.account();
    expect(account).toMatchObject({ email: "ana@gmail.com", name: "Ana" });
    expect([...ana.cookies.keys()]).toEqual(["xvois_session"]);
    expect(await browser().signInByGoogle()).toBe("/account");
    expect(await events(account?.id ?? "")).toEqual([
      "account.created ok google",
      "session.created ok google",
      "session.created ok google",
    ]);
  });

  it.each(["https://evil.example", "//evil.example", "/\\evil.example", "/.//evil.example", "/\t/evil.example", "javascript:alert(1)"])(
    "never sends the person to %j",
    async (next) => {
      expect(await setup().browser().signInByGoogle(next)).toBe("/account");
    },
  );

  it("refuses the answer to a sign-in that another browser started", async () => {
    const { browser, store } = setup();
    const [eve, victim] = [browser(), browser()];
    const stolen = await eve.toGoogle();
    expect(await victim.back(stolen)).toBe("/signin?problem=GOOGLE_FAILED");
    await victim.toGoogle();
    expect(await victim.back(stolen)).toBe("/signin?problem=GOOGLE_FAILED");
    expect(await victim.account()).toBeUndefined();
    expect(await store.list("sessions")).toEqual([]);
  });

  it.each([
    ["a nonce of another sign-in", { nonce: "swapped" }],
    ["the audience of another app", { aud: "other-client" }],
  ])("refuses a token with %s", async (_name, change) => {
    const { browser, events } = setup();
    fake.claims = (claims) => ({ ...claims, ...change });
    const ana = browser();
    expect(await ana.signInByGoogle("/sites")).toBe("/signin?problem=GOOGLE_FAILED&next=%2Fsites");
    expect(await ana.account()).toBeUndefined();
    expect(await events("signed-out")).toEqual(["signin.failed failed GOOGLE_FAILED"]);
  });

  it("does not open the account of someone else who has the same address", async () => {
    const { browser, lastCode, accounts } = setup();
    const ana = browser();
    await ana.signInByCode(lastCode);
    const account = await ana.account();
    for (const verified of [true, false]) {
      const eve = browser();
      fake.person = { sub: "google-eve", email, email_verified: verified };
      expect(await eve.signInByGoogle()).toBe("/signin?problem=EMAIL_NEEDS_CODE");
      expect(await eve.account()).toBeUndefined();
    }
    expect(await accounts.identities(account?.id ?? "")).toHaveLength(1);
  });

  it("joins the account after a code proved the address in the same browser", async () => {
    const { browser, lastCode, accounts } = setup();
    const { account } = await accounts.signInWithEmail(email);
    fake.person = { sub: "google-ana", email, email_verified: true };
    const ana = browser();
    expect(await ana.signInByGoogle()).toBe("/signin?problem=EMAIL_NEEDS_CODE");
    expect((await ana.signInByCode(lastCode)).status).toBe(200);
    expect((await ana.account())?.id).toBe(account.id);
    const phone = browser();
    expect(await phone.signInByGoogle()).toBe("/account");
    expect((await phone.account())?.id).toBe(account.id);
  });

  it("does not add a Google sign-in whose address Google never verified, or that differs from the proven one", async () => {
    const { browser, lastCode } = setup();
    fake.person = { sub: "google-eve", email, email_verified: false };
    const shared = browser();
    await shared.signInByGoogle();
    await shared.signInByCode(lastCode);
    expect(await browser().signInByGoogle()).toBe("/signin?problem=EMAIL_NEEDS_CODE");
    fake.person = { sub: "google-eve", email: "eve@shop.example", email_verified: true };
    const other = browser();
    await other.signInByGoogle();
    await other.signInByCode(lastCode);
    expect(await browser().signInByGoogle()).toBe("/signin?problem=EMAIL_NEEDS_CODE");
  });

  it("neither switches accounts nor counts as a new proof while signed in", async () => {
    const { browser, clock } = setup();
    const ana = browser();
    await ana.signInByGoogle();
    const account = await ana.account();
    clock.ahead += 11 * MINUTE;
    expect(await ana.signInByGoogle("/sites")).toBe("/sites");
    expect(await (await ana.calls.get("session")).json()).toMatchObject({ account, recent: false });
    fake.person = { sub: "google-budi", email: "budi@gmail.com", email_verified: true };
    expect(await ana.signInByGoogle()).toBe("/signin?problem=GOOGLE_FAILED");
    expect(await ana.account()).toEqual(account);
  });

  it("brings a person back to a long consent request, also after a problem", async () => {
    const query = new URLSearchParams({
      client_id: "https://assistant.example/client.json",
      state: "s".repeat(2_000),
      scope: "sites:read",
    });
    const next = `/oauth/authorize?${query}`;
    const { browser } = setup();
    expect(await browser().signInByGoogle(next)).toBe(next);
    fake.cancel = true;
    const back = new URL(await browser().signInByGoogle(next), ORIGIN);
    expect([back.pathname, back.searchParams.get("problem"), back.searchParams.get("next")]).toEqual(["/signin", "GOOGLE_CANCELLED", next]);
  });

  it("tells a cancelled sign-in from a failed one", async () => {
    fake.cancel = true;
    expect(await setup().browser().signInByGoogle("/sites")).toBe("/signin?problem=GOOGLE_CANCELLED&next=%2Fsites");
  });
});

const passkeyShape = {
  response: { ...createAuthenticator({ origin: ORIGIN, rpId: "localhost" }).create({ challenge: "AA", user: { id: "AA" } }) },
  name: "x",
};

describe("passkeys", () => {
  it("adds one, signs in with it, confirms with it, and removes it", async () => {
    const { browser, lastCode, clock, events } = setup();
    const ana = browser();
    await ana.signInByCode(lastCode);
    const account = await ana.account();
    const { authenticator, id } = await ana.addPasskey();

    const phone = browser();
    expect(await (await phone.usePasskey(authenticator)).json()).toEqual({ account });
    clock.ahead += 11 * MINUTE;
    expect(await problem(await phone.calls.delete("removePasskey", id))).toEqual([403, "STEP_UP_REQUIRED"]);
    expect((await phone.usePasskey(authenticator)).status).toBe(200);
    expect(await (await phone.calls.get("passkeys")).json()).toMatchObject({ passkeys: [{ id, name: "Laptop" }] });
    expect(await (await phone.calls.delete("removePasskey", id)).json()).toEqual({ removed: true });
    expect(await problem(await phone.calls.delete("removePasskey", id))).toEqual([404, "NOT_FOUND"]);
    expect(await problem(await browser().usePasskey(authenticator))).toEqual([422, "VALIDATION_FAILED", "PASSKEY_FAILED"]);
    expect(await events(account?.id ?? "")).toEqual(
      expect.arrayContaining(["passkey.added ok", "session.created ok passkey", "session.refreshed ok passkey", "passkey.removed ok"]),
    );
  });

  it("refuses a recorded answer", async () => {
    const { browser, lastCode, store, events } = setup();
    const ana = browser();
    await ana.signInByCode(lastCode);
    const { authenticator } = await ana.addPasskey();
    const phone = browser();
    const ask = (await (await phone.calls.post("passkeyOptions")).json()) as { challenge: string };
    const cookies = new Map(phone.cookies);
    const response = authenticator.get(ask);
    expect((await phone.calls.post("passkeyVerify", { response })).status).toBe(200);
    const count = (await store.list("sessions")).length;

    const replay = browser();
    replay.cookies = cookies;
    expect(await problem(await replay.calls.post("passkeyVerify", { response }))).toEqual([422, "VALIDATION_FAILED", "PASSKEY_FAILED"]);
    await replay.calls.post("passkeyOptions");
    expect(await problem(await replay.calls.post("passkeyVerify", { response }))).toEqual([422, "VALIDATION_FAILED", "PASSKEY_FAILED"]);
    expect(await store.list("sessions")).toHaveLength(count);
    expect(await events((await ana.account())?.id ?? "")).toContain("signin.failed failed PASSKEY_FAILED");
  });

  it("does not switch to the account of another passkey", async () => {
    const { browser, lastCode } = setup();
    const [ana, budi] = [browser(), browser()];
    await ana.signInByCode(lastCode);
    await budi.signInByCode(lastCode, "budi@shop.example");
    const { authenticator } = await budi.addPasskey();
    const before = await ana.account();
    expect(await problem(await ana.usePasskey(authenticator))).toEqual([409, "CONFLICT", "OTHER_ACCOUNT"]);
    expect(await ana.account()).toEqual(before);
  });
});

describe("deleting the account", () => {
  it("runs the clean-up of the other parts, then removes everything", async () => {
    const cleaned: string[] = [];
    const { browser, lastCode, store } = setup({
      onDelete: [async (id) => void cleaned.push(`grants ${id}`), async (id) => void cleaned.push(`sites ${id}`)],
    });
    const [ana, phone] = [browser(), browser()];
    await ana.signInByCode(lastCode);
    await phone.signInByCode(lastCode);
    const { authenticator } = await ana.addPasskey();
    const id = (await ana.account())?.id ?? "";
    expect(await (await ana.calls.deleteAccount()).json()).toEqual({ deleted: true });
    expect(cleaned).toEqual([`grants ${id}`, `sites ${id}`]);
    expect(ana.cookies.has("xvois_session")).toBe(false);
    expect(await phone.account()).toBeUndefined();
    for (const collection of ["accounts", "identities", "passkeys", "sessions"])
      expect(await store.list(collection), collection).toEqual([]);
    expect((await browser().usePasskey(authenticator)).status).toBe(422);
    const again = browser();
    await again.signInByCode(lastCode);
    expect((await again.account())?.id).not.toBe(id);
  });

  it("keeps the account when a clean-up fails, so the person can try again", async () => {
    let broken = true;
    const { browser, lastCode, errors, events } = setup({
      onDelete: [
        async () => {
          if (broken) throw new Error("grants are not available");
        },
      ],
    });
    const ana = browser();
    await ana.signInByCode(lastCode);
    const id = (await ana.account())?.id ?? "";
    expect(await problem(await ana.calls.deleteAccount())).toEqual([500, "ACTION_FAILED"]);
    expect(errors).toHaveLength(1);
    expect((await ana.account())?.id).toBe(id);
    broken = false;
    expect((await ana.calls.deleteAccount()).status).toBe(200);
    expect(await events(id)).toEqual(expect.arrayContaining(["account.deleted failed", "account.deleted ok"]));
  });
});

describe("every route", () => {
  const signedIn = (http: AuthHttp): Array<[string, (request: Request) => Promise<Response>, string]> => [
    ["signOut", http.signOut, "POST"],
    ["sessions", http.sessions, "GET"],
    ["endSession", (request) => http.endSession(request, "others"), "DELETE"],
    ["passkeys", http.passkeys, "GET"],
    ["addPasskeyOptions", http.addPasskeyOptions, "POST"],
    ["removePasskey", (request) => http.removePasskey(request, "x"), "DELETE"],
    ["activity", http.activity, "GET"],
    ["deleteAccount", http.deleteAccount, "DELETE"],
  ];

  it("accepts no agent token and no session value outside the cookie", async () => {
    const { http, browser, lastCode, sessions } = setup();
    const ana = browser();
    await ana.signInByCode(lastCode);
    for (const token of ["an-agent-access-token", ana.cookies.get("xvois_session")]) {
      const headers = { authorization: `Bearer ${token}` };
      for (const [name, route, method] of signedIn(http)) {
        const request = new Browser(http).request(method, "/", method === "POST" ? {} : undefined, headers);
        expect(await problem(await route(request)), name).toEqual([401, "UNAUTHENTICATED"]);
      }
      const adding = new Browser(http).request("POST", "/", passkeyShape, headers);
      expect(await problem(await http.addPasskey(adding))).toEqual([401, "UNAUTHENTICATED"]);
      const shown = await http.session(new Browser(http).request("GET", "/", undefined, headers));
      expect(await shown.json()).toMatchObject({ recent: false });
      expect(await sessions.read({ headers: new Headers(headers) })).toBeUndefined();
    }
  });

  it("changes nothing for another site", async () => {
    const { http, browser, lastCode } = setup();
    const ana = browser();
    await ana.signInByCode(lastCode);
    for (const [name, route, method] of signedIn(http).filter(([, , method]) => method !== "GET")) {
      const request = ana.request(method, "/", method === "POST" ? {} : undefined, { origin: "https://evil.example" });
      expect(await problem(await route(request)), name).toEqual([403, "FORBIDDEN"]);
    }
    expect(await ana.account()).toBeDefined();
  });

  it("writes no code, cookie or token into the log or the store", async () => {
    const { browser, lastCode, store } = setup();
    const ana = browser();
    await ana.calls.post("emailStart", { email });
    const secrets = [lastCode(), ...ana.cookies.values()];
    await ana.calls.post("emailVerify", { email, code: "000000" === lastCode() ? "111111" : "000000" });
    await ana.calls.post("emailVerify", { email, code: lastCode() });
    secrets.push(...ana.cookies.values());
    const kept = JSON.stringify(
      [...(store as unknown as { collections: Map<string, Map<string, { json: string }>> }).collections].map(([name, rows]) => [
        name,
        [...rows].map(([id, row]) => [id, row.json]),
      ]),
    );
    for (const secret of secrets) expect(kept).not.toMatch(new RegExp(`\\b${secret}\\b`));
  });

  it("leaves only the session and the account behind once the rest ran out", async () => {
    const { browser, lastCode, store, clock } = setup();
    const ana = browser();
    await ana.signInByCode(lastCode);
    await ana.calls.post("passkeyOptions");
    await browser().calls.post("emailStart", { email: "budi@shop.example" });
    clock.ahead = 3 * 24 * 60 * MINUTE;
    await removeExpiredSignInData(store, Date.now() + clock.ahead);
    for (const collection of ["signin_flows", "email_codes", "signin_limits"]) expect(await store.list(collection), collection).toEqual([]);
    expect(await ana.account()).toBeDefined();
  });
});

describe("a server without the settings", () => {
  it("offers nothing without the secret, says so clearly, and still answers the pages", async () => {
    const google = { XVOIS_GOOGLE_CLIENT_ID: "a", XVOIS_GOOGLE_CLIENT_SECRET: "b" };
    const { browser, errors } = setup({ env: google });
    const ana = browser();
    expect(await (await ana.calls.get("session")).json()).toEqual({ recent: false, methods: { google: false, email: false } });
    expect(await problem(await ana.calls.post("emailStart", { email }))).toEqual([503, "CONFIG_ERROR"]);
    expect(await problem(await ana.calls.post("emailVerify", { email, code: "123456" }))).toEqual([503, "CONFIG_ERROR"]);
    expect(await problem(await ana.calls.post("passkeyOptions"))).toEqual([503, "CONFIG_ERROR"]);
    expect(await ana.back("/x?code=a&state=b")).toBe("/signin?problem=GOOGLE_FAILED");
    expect(errors).toHaveLength(4);
    for (const error of errors) expect(String(error)).toContain("XVOIS_AUTH_SECRET");
  });

  it("does not offer Google or email when they are not set up", async () => {
    const { browser, http, errors } = setup({ env: { XVOIS_AUTH_SECRET: SECRET }, mail: false });
    const ana = browser();
    expect(await (await ana.calls.get("session")).json()).toMatchObject({ methods: { google: false, email: false } });
    expect(await problem(await ana.calls.post("emailStart", { email }))).toEqual([503, "CONFIG_ERROR"]);
    const start = await http.googleStart(ana.request("GET", "/x?next=/sites"));
    expect(start.headers.get("location")).toBe(`${ORIGIN}/signin?problem=GOOGLE_FAILED&next=%2Fsites`);
    expect((await ana.calls.post("passkeyOptions")).status).toBe(200);
    expect(errors).toHaveLength(2);
  });
});
