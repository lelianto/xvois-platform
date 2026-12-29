import { createHash, randomBytes } from "node:crypto";
import { XvoisError } from "@xvois/shared";
import type { Store, StoreTransaction } from "@xvois/store";
import {
  checkDnsProof,
  checkFileProof,
  checkTagProof,
  DNS_VERIFICATION_LABEL,
  DNS_VERIFICATION_PREFIX,
  DOMAIN_VERIFICATION_PATH,
  DOMAIN_VERIFICATION_PREFIX,
  META_VERIFICATION_NAME,
  parseVerifiableSite,
  type FetchText,
  type ProofResult,
  type TxtLookup,
  type VerifiableSite,
} from "./domain-proof.js";
import { type DomainVerificationMethod, isDomainVerificationMethod } from "./ownership.js";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** How long an account has to put its token in place. */
export const CLAIM_TOKEN_DAYS = 7;
/** After the proof is gone, the agent still answers for this long, so a mistake in DNS does not switch it off at once. */
export const PROOF_GRACE_HOURS = 72;
/** An outage does not end ownership, but a proof that nobody could check for this long does not count any more. */
export const PROOF_MAX_UNSEEN_DAYS = 7;
export const MAX_CHECKS_PER_HOUR = 10;
/** Looks that an open page makes by itself. Counted apart, so they never use up the checks that a person asks for. */
export const MAX_LOOKS_PER_HOUR = 60;
export const MAX_DOMAINS_PER_ACCOUNT = 5;

const CLAIMS = "site_claims";
const OWNERS = "site_owners";
const ACCOUNTS = "claim_accounts";
const EVENTS = "verification_events";
const EPOCHS = "site_epochs";

type SiteClaim = {
  accountId: string;
  domain: string;
  host: string;
  /** Made here and never accepted from outside: once it is in DNS, everybody can read it. */
  token: string;
  /** Applies until the first success. After that the record stays in place as lasting proof. */
  expiresAt: string;
  provenAt?: string;
  /** Times of the checks in the last hour. */
  checks: number[];
  /** The same for looks. */
  looks?: number[];
};

type SiteOwner = {
  accountId: string;
  domain: string;
  host: string;
  method: DomainVerificationMethod;
  /** Goes up when the domain moves to another account. Approvals and keys of an earlier epoch are void. */
  epoch: number;
  verifiedAt: string;
  lastSeenAt: string;
  missingSince?: string;
};

export interface ClaimInstructions {
  domain: string;
  host: string;
  status: "pending" | "verified";
  /** Only while the claim is pending. */
  expiresAt?: string;
  dns: { type: "TXT"; name: string; shortName: string; value: string };
  file: { url: string; content: string };
  /** One line for the head of the home page. It is text only: no script, and nothing is loaded from XVOIS. */
  tag: { page: string; line: string };
}

/**
 * `verified`: everything may run. `missing`: the proof is gone, so nothing with a price may be promised.
 * `lapsed`: the agent must be off until the owner proves the domain again.
 */
export type OwnershipStatus = "verified" | "missing" | "lapsed";

export interface Ownership {
  accountId: string;
  domain: string;
  /** Hosts that the proof covers. DNS also covers `www.`; a file and a tag cover the exact host only. */
  hosts: string[];
  method: DomainVerificationMethod;
  epoch: number;
  verifiedAt: string;
  status: OwnershipStatus;
  /** When the proof was first found to be gone. Only while it is gone. */
  missingSince?: string;
}

export interface SiteClaimsOptions {
  store: Store;
  lookupTxt: TxtLookup;
  fetchText: FetchText;
  /** Reads the home page for the tag. See `createGuardedFetchPage`. */
  fetchPage: FetchText;
  /** Only for local tests. Lets `shop.localhost` with any port be claimed by DNS. */
  allowLoopback?: boolean;
  now?: () => number;
}

const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** Who controls which domain. One domain has at most one owner, and only a proof that XVOIS checked itself counts. */
export class SiteClaims {
  private readonly now: () => number;

  constructor(private readonly options: SiteClaimsOptions) {
    this.now = options.now ?? Date.now;
  }

  private site(siteUrl: string): VerifiableSite {
    return parseVerifiableSite(siteUrl, { allowLoopback: this.options.allowLoopback === true });
  }

  /** What `start` returned, without changing anything. Undefined when a new `start` is needed. */
  async instructions(accountId: string, siteUrl: string): Promise<ClaimInstructions | undefined> {
    const { host, domain } = this.site(siteUrl);
    const [claim, owner] = await Promise.all([
      this.options.store.get<SiteClaim>(CLAIMS, claimId(accountId, domain)),
      this.options.store.get<SiteOwner>(OWNERS, domain),
    ]);
    if (!claim || !isUsable(claim, this.now())) return undefined;
    const owned = owner?.accountId === accountId;
    return owned || claim.host === host ? instructions(claim, owned) : undefined;
  }

  /** Gives an account its own token for a domain. Asking again returns the same token while it is valid. */
  async start(accountId: string, siteUrl: string): Promise<ClaimInstructions> {
    const { host, domain } = this.site(siteUrl);
    const id = claimId(accountId, domain);
    const now = this.now();
    return this.options.store.transaction(async (tx) => {
      const [account, claim, owner] = await Promise.all([
        tx.get<{ domains: string[] }>(ACCOUNTS, accountId),
        tx.get<SiteClaim>(CLAIMS, id),
        tx.get<SiteOwner>(OWNERS, domain),
      ]);
      const owned = owner?.accountId === accountId;
      const others = (account?.domains ?? []).filter((other) => other !== domain);
      const claims = await Promise.all(others.map((other) => tx.get<SiteClaim>(CLAIMS, claimId(accountId, other))));
      const active = others.filter((_other, index) => claims[index] && isUsable(claims[index], now));
      if (!owned && active.length >= MAX_DOMAINS_PER_ACCOUNT) {
        throw new XvoisError("RATE_LIMITED", `One account can set up ${MAX_DOMAINS_PER_ACCOUNT} domains.`);
      }
      const usable = claim && isUsable(claim, now) ? claim : undefined;
      const next: SiteClaim = {
        accountId,
        domain,
        // A file or tag covers one exact host, so an owner cannot change it here without a new check.
        host: owned ? owner.host : host,
        token: usable?.token ?? randomBytes(24).toString("hex"),
        expiresAt: usable?.expiresAt ?? new Date(now + CLAIM_TOKEN_DAYS * DAY_MS).toISOString(),
        ...(usable?.provenAt ? { provenAt: usable.provenAt } : {}),
        checks: claim?.checks ?? [],
        looks: claim?.looks ?? [],
      };
      tx.set(CLAIMS, id, next);
      tx.set(ACCOUNTS, accountId, { domains: [...active, domain] });
      return instructions(next, owned);
    });
  }

  /**
   * Checks the proof of this account. Takes no token on purpose. Throws `DOMAIN_VERIFICATION_FAILED` with the problem,
   * or `CONFLICT` when another account still has its proof in place.
   */
  async verify(accountId: string, siteUrl: string, method: DomainVerificationMethod): Promise<Ownership> {
    requireMethod(method);
    const { domain } = this.site(siteUrl);
    const id = claimId(accountId, domain);
    const claim = await this.countCheck(id, "checks", MAX_CHECKS_PER_HOUR);

    const proof = await this.check(claim, method);
    if (proof.state !== "present") {
      await this.record(claim, method, proof.problem);
      throw new XvoisError("DOMAIN_VERIFICATION_FAILED", proof.message, { problem: proof.problem });
    }

    const before = await this.options.store.get<SiteOwner>(OWNERS, domain);
    if (before && before.accountId !== accountId) await this.requireGone(before, claim, method);

    const at = new Date(this.now()).toISOString();
    const owner = await this.options.store.transaction(async (tx) => {
      const [current, stored] = await Promise.all([tx.get<SiteOwner>(OWNERS, domain), tx.get<SiteClaim>(CLAIMS, id)]);
      if (stored?.token !== claim.token) throw new XvoisError("CONFLICT", "This setup was changed during the check. Try again.");
      const same = current?.accountId === accountId;
      // Someone else may have become the owner, or proved it again, while the checks above were running.
      if (current && !same && (current.epoch !== before?.epoch || current.lastSeenAt !== before.lastSeenAt)) throw taken(domain);
      const next: SiteOwner = {
        accountId,
        domain,
        host: claim.host,
        method,
        epoch: current ? current.epoch + (same ? 0 : 1) : await nextEpoch(tx, domain),
        verifiedAt: at,
        lastSeenAt: at,
      };
      tx.set(OWNERS, domain, next);
      tx.set(CLAIMS, id, { ...stored, provenAt: at });
      if (current && !same) tx.delete(CLAIMS, claimId(current.accountId, domain));
      return next;
    });
    await this.record(claim, method, before && before.accountId !== accountId ? "MOVED" : "VERIFIED");
    return this.describe(owner);
  }

  /**
   * Looks whether the proof is in place, for a page that waits for it. Changes no owner and writes no history: when this finds
   * the proof, `verify` still decides. Throws like `verify` when the token ran out or after too many looks.
   */
  async look(accountId: string, siteUrl: string, method: DomainVerificationMethod): Promise<ProofResult> {
    requireMethod(method);
    const id = claimId(accountId, this.site(siteUrl).domain);
    return this.check(await this.countCheck(id, "looks", MAX_LOOKS_PER_HOUR), method);
  }

  /** The current owner, from the last check. Undefined when nobody proved this domain. */
  async owner(domain: string): Promise<Ownership | undefined> {
    const owner = await this.options.store.get<SiteOwner>(OWNERS, domain);
    return owner && this.describe(owner);
  }

  /** Looks at the proof again: every day, and before an agent goes live or gets a new key. */
  async recheck(domain: string): Promise<Ownership | undefined> {
    const owner = await this.options.store.get<SiteOwner>(OWNERS, domain);
    if (!owner) return undefined;
    const claim = await this.options.store.get<SiteClaim>(CLAIMS, claimId(owner.accountId, domain));
    // Without its token the proof cannot be checked, so it must not stay valid.
    const proof: ProofResult = claim
      ? await this.check({ ...claim, host: owner.host }, owner.method)
      : { state: "absent", problem: "DNS_NOT_FOUND", message: "The claim is gone." };
    const at = new Date(this.now()).toISOString();
    const after = await this.options.store.transaction(async (tx) => {
      const current = await tx.get<SiteOwner>(OWNERS, domain);
      if (!current || current.epoch !== owner.epoch || current.lastSeenAt !== owner.lastSeenAt) return current;
      const { missingSince, ...rest } = current;
      const next: SiteOwner =
        proof.state === "present"
          ? { ...rest, lastSeenAt: at }
          : { ...current, ...(proof.state === "absent" ? { missingSince: missingSince ?? at } : {}) };
      tx.set(OWNERS, domain, next);
      return next;
    });
    if (proof.state !== "present") await this.record(owner, owner.method, proof.problem);
    return after && this.describe(after);
  }

  /** Gives a domain up. The epoch is kept, so approvals of this time never come back for a later owner. */
  async release(accountId: string, domain: string): Promise<void> {
    const id = claimId(accountId, domain);
    await this.options.store.transaction(async (tx) => {
      const [account, owner] = await Promise.all([tx.get<{ domains: string[] }>(ACCOUNTS, accountId), tx.get<SiteOwner>(OWNERS, domain)]);
      tx.delete(CLAIMS, id);
      tx.set(ACCOUNTS, accountId, { domains: (account?.domains ?? []).filter((other) => other !== domain) });
      if (owner?.accountId !== accountId) return;
      tx.delete(OWNERS, domain);
      tx.set(EPOCHS, domain, { epoch: owner.epoch });
    });
  }

  private check(claim: SiteClaim, method: DomainVerificationMethod): Promise<ProofResult> {
    const { lookupTxt, fetchPage, fetchText } = this.options;
    if (method === "dns-txt") return checkDnsProof(claim.domain, claim.token, lookupTxt);
    const origin = `https://${claim.host}`;
    return method === "html-meta" ? checkTagProof(origin, claim.token, fetchPage) : checkFileProof(origin, claim.token, fetchText);
  }

  /** Counts per account, so nobody can use up the checks of the real owner. */
  private countCheck(id: string, kind: "checks" | "looks", max: number): Promise<SiteClaim> {
    const now = this.now();
    return this.options.store.transaction(async (tx) => {
      const claim = await tx.get<SiteClaim>(CLAIMS, id);
      if (!claim) throw new XvoisError("NOT_FOUND", "Start with the domain first, to get a token for it.");
      if (!isUsable(claim, now)) {
        throw new XvoisError("DOMAIN_VERIFICATION_FAILED", "This token ran out. Start again to get a new one.", {
          problem: "TOKEN_EXPIRED",
        });
      }
      const recent = (claim[kind] ?? []).filter((at) => at > now - HOUR_MS);
      if (recent.length >= max) {
        throw new XvoisError("RATE_LIMITED", `A domain can be checked ${max} times an hour. Try again later.`);
      }
      const next = { ...claim, [kind]: [...recent, now] };
      tx.set(CLAIMS, id, next);
      return next;
    });
  }

  /** Only the person who controls the domain can take the old proof away, so its absence is what lets a domain move. */
  private async requireGone(owner: SiteOwner, claim: SiteClaim, method: DomainVerificationMethod): Promise<void> {
    const old = await this.options.store.get<SiteClaim>(CLAIMS, claimId(owner.accountId, owner.domain));
    if (!old) return;
    const proof = await this.check({ ...old, host: owner.host }, owner.method);
    if (proof.state === "absent") return;
    // An outage of the old site must not block a new owner for ever.
    if (proof.state === "unknown" && this.describe(owner).status === "lapsed") return;
    await this.record(claim, method, "OWNED_BY_ANOTHER_ACCOUNT");
    throw taken(owner.domain);
  }

  private describe(owner: SiteOwner): Ownership {
    const { accountId, domain, host, method, epoch, verifiedAt, lastSeenAt, missingSince } = owner;
    const now = this.now();
    const lapsed =
      (missingSince !== undefined && now - Date.parse(missingSince) >= PROOF_GRACE_HOURS * HOUR_MS) ||
      now - Date.parse(lastSeenAt) >= PROOF_MAX_UNSEEN_DAYS * DAY_MS;
    return {
      accountId,
      domain,
      hosts: method === "dns-txt" ? [domain, `www.${domain}`] : [host],
      method,
      epoch,
      verifiedAt,
      status: lapsed ? "lapsed" : missingSince ? "missing" : "verified",
      ...(missingSince ? { missingSince } : {}),
    };
  }

  /** Never holds the token. */
  private async record(claim: { accountId: string; domain: string }, method: DomainVerificationMethod, result: string): Promise<void> {
    const at = new Date(this.now()).toISOString();
    const { accountId, domain } = claim;
    await this.options.store.transaction(async (tx) => {
      tx.set(EVENTS, `${domain}:${at}:${randomBytes(6).toString("hex")}`, { accountId, domain, method, result, at });
    });
  }
}

function requireMethod(method: unknown): void {
  if (!isDomainVerificationMethod(method)) {
    throw new XvoisError("INVALID_ARGUMENTS", "The method must be html-meta, dns-txt or well-known.");
  }
}

/** Continues after an earlier owner who gave the domain up. */
async function nextEpoch(tx: StoreTransaction, domain: string): Promise<number> {
  return ((await tx.get<{ epoch: number }>(EPOCHS, domain))?.epoch ?? 0) + 1;
}

function claimId(accountId: string, domain: string): string {
  if (!ACCOUNT_ID.test(accountId)) throw new XvoisError("INVALID_ARGUMENTS", "Invalid account id.");
  return createHash("sha256").update(`${accountId}\n${domain}`).digest("hex");
}

const isUsable = (claim: SiteClaim, now: number) => claim.provenAt !== undefined || Date.parse(claim.expiresAt) > now;

const taken = (domain: string) =>
  new XvoisError("CONFLICT", `Another account manages ${domain}. Ask its owner, or remove the old verification record and try again.`);

function instructions(claim: SiteClaim, owned: boolean): ClaimInstructions {
  return {
    domain: claim.domain,
    host: claim.host,
    status: owned ? "verified" : "pending",
    ...(claim.provenAt ? {} : { expiresAt: claim.expiresAt }),
    dns: {
      type: "TXT",
      name: `${DNS_VERIFICATION_LABEL}.${claim.domain}`,
      shortName: DNS_VERIFICATION_LABEL,
      value: `${DNS_VERIFICATION_PREFIX}${claim.token}`,
    },
    file: { url: `https://${claim.host}${DOMAIN_VERIFICATION_PATH}`, content: `${DOMAIN_VERIFICATION_PREFIX}${claim.token}` },
    tag: { page: `https://${claim.host}/`, line: `<meta name="${META_VERIFICATION_NAME}" content="${claim.token}">` },
  };
}
