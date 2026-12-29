import { randomBytes } from "node:crypto";
import { XvoisError } from "@xvois/shared";
import type { Store } from "@xvois/store";
import type { Accounts } from "./accounts.js";
import { digest, expiresOn, isToken, randomToken } from "./accounts-keys.js";
import type { CurrentSession, HumanActor, SessionReader } from "./contract.js";
import { createCookies } from "./sessions-web.js";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
export const SESSION_IDLE_MS = 14 * DAY_MS;
export const SESSION_MAX_MS = 60 * DAY_MS;
/** The last use is written at most this often, so reading a page does not cost a write. */
const TOUCH_MS = HOUR_MS;
const SESSIONS = "sessions";
const COOKIE = "xvois_session";
const PAGE = 200;

/** Stored under the hash of the cookie value. The value itself is never stored. */
type SessionRecord = {
  /** Shown to the person. Knowing it does not open the session. */
  id: string;
  accountId: string;
  device: string;
  createdAt: number;
  lastUsedAt: number;
  authenticatedAt: number;
  expiresOn: string;
};

export interface SessionInfo {
  id: string;
  current: boolean;
  device: string;
  createdAt: string;
  lastUsedAt: string;
}

export interface OpenedSession {
  /** The `Set-Cookie` value. The only place where the session value appears. */
  cookie: string;
  current: CurrentSession;
}

interface CookieRequest {
  headers: Headers;
}

export interface Sessions extends SessionReader {
  /** Always a new session with a new value, whatever cookie the browser sent. */
  create(accountId: string, from: { userAgent?: string | null; device?: string }): Promise<OpenedSession>;
  /** After a new proof: `authenticatedAt` becomes now, and the cookie gets a new value. Undefined without a session. */
  refresh(request: CookieRequest): Promise<OpenedSession | undefined>;
  /** Newest first. */
  list(actor: HumanActor): Promise<SessionInfo[]>;
  end(request: CookieRequest): Promise<void>;
  /** False when this person has no such session. */
  endById(accountId: string, sessionId: string): Promise<boolean>;
  /** Returns how many ended. */
  endAll(accountId: string, exceptSessionId?: string): Promise<number>;
  clearCookie(): string;
}

export function createSessions(options: { store: Store; accounts: Accounts; publicUrl: string; now?: () => number }): Sessions {
  const { store, accounts } = options;
  const now = options.now ?? Date.now;
  const cookies = createCookies(options.publicUrl);

  const isOpen = (session: SessionRecord, at: number) =>
    at - session.lastUsedAt < SESSION_IDLE_MS && at - session.createdAt < SESSION_MAX_MS;

  function keyOf(request: CookieRequest): string | undefined {
    const value = cookies.read(request, COOKIE);
    return isToken(value) ? digest("session", value) : undefined;
  }

  async function describe(session: SessionRecord): Promise<CurrentSession | undefined> {
    const account = await accounts.get(session.accountId);
    const { accountId, id: sessionId, authenticatedAt } = session;
    return account && { account, actor: { kind: "human", accountId, sessionId, authenticatedAt } };
  }

  async function open(session: SessionRecord, value: string): Promise<OpenedSession | undefined> {
    const current = await describe(session);
    return current && { cookie: cookies.set(COOKIE, value, (session.createdAt + SESSION_MAX_MS - now()) / 1000), current };
  }

  /** All records of one person, also those that ran out. */
  async function records(accountId: string): Promise<Array<{ key: string; session: SessionRecord }>> {
    const all: Array<{ key: string; session: SessionRecord }> = [];
    for (let after = ""; ; ) {
      const where = { field: "accountId", value: accountId };
      const page = await store.list<SessionRecord>(SESSIONS, { where, limit: PAGE, ...(after ? { after } : {}) });
      all.push(...page.map(({ id, data }) => ({ key: id, session: data })));
      const last = page.at(-1);
      if (!last || page.length < PAGE) return all;
      after = last.id;
    }
  }

  async function remove(keys: string[]): Promise<void> {
    for (let from = 0; from < keys.length; from += PAGE) {
      await store.transaction(async (tx) => {
        for (const key of keys.slice(from, from + PAGE)) tx.delete(SESSIONS, key);
      });
    }
  }

  return {
    async read(request) {
      const key = keyOf(request);
      if (!key) return undefined;
      const session = await store.get<SessionRecord>(SESSIONS, key);
      const at = now();
      if (!session || !isOpen(session, at)) return undefined;
      if (at - session.lastUsedAt >= TOUCH_MS) {
        await store.transaction(async (tx) => {
          const latest = await tx.get<SessionRecord>(SESSIONS, key);
          // It may have ended, or another request may have written this already.
          if (latest && at - latest.lastUsedAt >= TOUCH_MS) tx.set(SESSIONS, key, { ...latest, lastUsedAt: at });
        });
      }
      return describe(session);
    },

    async create(accountId, { userAgent, device }) {
      const value = randomToken();
      const at = now();
      const session: SessionRecord = {
        id: randomBytes(12).toString("hex"),
        accountId,
        device: device ?? describeDevice(userAgent ?? ""),
        createdAt: at,
        lastUsedAt: at,
        authenticatedAt: at,
        expiresOn: expiresOn(at + SESSION_MAX_MS),
      };
      await store.transaction(async (tx) => tx.set(SESSIONS, digest("session", value), session));
      const opened = await open(session, value);
      if (!opened) throw new XvoisError("NOT_FOUND", "This account does not exist.");
      return opened;
    },

    async refresh(request) {
      const key = keyOf(request);
      if (!key) return undefined;
      const value = randomToken();
      const at = now();
      const next = await store.transaction(async (tx) => {
        const session = await tx.get<SessionRecord>(SESSIONS, key);
        if (!session || !isOpen(session, at)) return undefined;
        const renewed = { ...session, lastUsedAt: at, authenticatedAt: at };
        tx.delete(SESSIONS, key);
        tx.set(SESSIONS, digest("session", value), renewed);
        return renewed;
      });
      return next && open(next, value);
    },

    async list(actor) {
      const at = now();
      return (await records(actor.accountId))
        .filter(({ session }) => isOpen(session, at))
        .sort((left, right) => right.session.createdAt - left.session.createdAt)
        .map(({ session }) => ({
          id: session.id,
          current: session.id === actor.sessionId,
          device: session.device,
          createdAt: new Date(session.createdAt).toISOString(),
          lastUsedAt: new Date(session.lastUsedAt).toISOString(),
        }));
    },

    async end(request) {
      const key = keyOf(request);
      if (key) await remove([key]);
    },

    async endById(accountId, sessionId) {
      const found = (await records(accountId)).filter(({ session }) => session.id === sessionId);
      await remove(found.map(({ key }) => key));
      return found.length > 0;
    },

    async endAll(accountId, exceptSessionId) {
      const found = (await records(accountId)).filter(({ session }) => session.id !== exceptSessionId);
      await remove(found.map(({ key }) => key));
      return found.length;
    },

    clearCookie: () => cookies.clear(COOKIE),
  };
}

// The order matters: Edge and Opera also say Chrome, Chrome also says Safari, and Android also says Linux.
const BROWSERS: Array<[RegExp, string]> = [
  [/Edg\//, "Edge"],
  [/OPR\//, "Opera"],
  [/SamsungBrowser\//, "Samsung Internet"],
  [/Firefox\/|FxiOS\//, "Firefox"],
  [/Chrome\/|CriOS\//, "Chrome"],
  [/Safari\//, "Safari"],
];
const SYSTEMS: Array<[RegExp, string]> = [
  [/iPhone/, "iPhone"],
  [/iPad/, "iPad"],
  [/Android/, "Android"],
  [/Windows/, "Windows"],
  [/Macintosh/, "Mac"],
  [/CrOS/, "ChromeOS"],
  [/Linux/, "Linux"],
];

/** Only names from the lists above are kept, never the text that the client sent. */
function describeDevice(userAgent: string): string {
  const find = (names: Array<[RegExp, string]>) => names.find(([pattern]) => pattern.test(userAgent))?.[1];
  const [browser, system] = [find(BROWSERS), find(SYSTEMS)];
  if (browser && system) return `${browser} on ${system}`;
  return browser ?? system ?? "Unknown device";
}
