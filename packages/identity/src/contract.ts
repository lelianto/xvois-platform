/** Types that the parts of XVOIS share about who acts. No code here, so browser files may import it. */

export interface Account {
  id: string;
  email: string;
  name?: string;
  createdAt: string;
}

export interface HumanActor {
  kind: "human";
  accountId: string;
  sessionId: string;
  /** When this person last proved who they are, in milliseconds. Not the last use of the session. */
  authenticatedAt: number;
}

export const AGENT_SCOPES = ["sites:read", "sites:refresh", "sites:pause"] as const;
export type AgentScope = (typeof AGENT_SCOPES)[number];

export interface AgentActor {
  kind: "agent";
  /** The person who gave the grant. */
  accountId: string;
  clientId: string;
  grantId: string;
  scopes: readonly AgentScope[];
  domains: "all" | readonly string[];
}

/** A scheduled job of XVOIS itself. */
export interface SystemActor {
  kind: "system";
  accountId: string;
}

export type Actor = HumanActor | AgentActor | SystemActor;

export interface CurrentSession {
  account: Account;
  actor: HumanActor;
}

/** Reads the session cookie of a request. Undefined when nobody is signed in. Never accepts an agent token. */
export interface SessionReader {
  read(request: { headers: Headers }): Promise<CurrentSession | undefined>;
}

/** Reads the bearer token of a request to `resource`. Never accepts a session cookie. */
export interface AgentTokenReader {
  /** Throws `UNAUTHENTICATED` when the token is missing, expired, revoked or meant for another resource. */
  read(request: { headers: Headers }, resource: string): Promise<AgentActor>;
}

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(mail: Mail): Promise<void>;
}

export interface AuditEntry {
  id: string;
  at: string;
  accountId: string;
  actor: { kind: Actor["kind"]; clientId?: string; grantId?: string };
  /** For example `session.created`, `grant.revoked`, `sites.pause`. */
  action: string;
  /** A domain, a grant id or similar. Never a secret. */
  target?: string;
  result: "ok" | "refused" | "failed";
  /** An error code or a short fact. Never a token, a code or the text of a message. */
  detail?: string;
}

export interface AuditLog {
  record(entry: Omit<AuditEntry, "id" | "at" | "accountId" | "actor"> & { actor: Actor }): Promise<void>;
  /** Newest first. `before` is the id of the last entry of the page before. */
  list(accountId: string, options?: { before?: string; limit?: number }): Promise<AuditEntry[]>;
}
