import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** 256 random bits, so a plain hash is enough: there is nothing to guess and no password to protect. */
export const randomSecret = () => randomBytes(32).toString("base64url");
export const newGrantId = () => randomBytes(16).toString("hex");
export const hashOf = (value: string) => createHash("sha256").update(value).digest("base64url");

export function sameHash(value: string, stored: string | undefined): boolean {
  const [left, right] = [Buffer.from(hashOf(value)), Buffer.from(stored ?? "")];
  return left.length === right.length && timingSafeEqual(left, right);
}

const GRANT_ID = /^[0-9a-f]{32}$/;
export const isGrantId = (value: string) => GRANT_ID.test(value);

const AGENT_PREFIX = "agent_";
/** The client id of an agent that a person registered. It never looks like the address of a client document. */
export const agentClientId = (grantId: string) => `${AGENT_PREFIX}${grantId}`;
export function grantOfAgent(clientId: string): string | undefined {
  const id = clientId.startsWith(AGENT_PREFIX) ? clientId.slice(AGENT_PREFIX.length) : "";
  return isGrantId(id) ? id : undefined;
}

/**
 * Every value names its grant, so one read finds everything about it and ending the grant ends them all. The prefix says
 * what it is, for people and for programs that look for leaked secrets. A refresh token has two secrets: the first stays
 * the same for the life of the grant, the second changes each time.
 */
export type CredentialKind = "xvc" | "xva" | "xvr";
const CREDENTIAL = /^(xv[car])_([0-9a-f]{32})\.([A-Za-z0-9_-]{43})(?:\.([A-Za-z0-9_-]{43}))?$/;

export const formatCredential = (kind: CredentialKind, grantId: string, ...secrets: string[]) =>
  `${kind}_${[grantId, ...secrets].join(".")}`;

export interface Credential {
  kind: CredentialKind;
  grantId: string;
  secret: string;
  /** Only in a refresh token. */
  turn?: string;
}

export function parseCredential(value: string): Credential | undefined {
  const [, kind, grantId, secret, turn] = CREDENTIAL.exec(value) ?? [];
  if (!kind || !grantId || !secret || (kind === "xvr") !== (turn !== undefined)) return undefined;
  return { kind: kind as CredentialKind, grantId, secret, ...(turn ? { turn } : {}) };
}
