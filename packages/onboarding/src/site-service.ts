import { randomUUID } from "node:crypto";
import { isAllowed, authorize, type Actor, type AuditLog, type SiteAction } from "@xvois/identity";
import type { ExcerptSelector } from "@xvois/runtime";
import { XvoisError } from "@xvois/shared";
import type { Store } from "@xvois/store";
import {
  createApprovalRecord,
  createOfferApproval,
  createPageApproval,
  DNS_VERIFICATION_PREFIX,
  hashVerificationToken,
  MAX_APPROVAL_DAYS,
  MAX_DOMAINS_PER_ACCOUNT,
  parseVerifiableSite,
  sitePageFingerprint,
  type ClaimInstructions,
  type Ownership,
  type SiteClaims,
} from "@xvois/trust";
import { readBuyLink } from "./buy-links.js";
import type { ContentStore, SiteContent } from "./content-store.js";
import type { ApprovalInput, OwnerStatement, SiteDetails, SiteService, SiteSummary } from "./contract.js";
import { countUse, DAY_MS, timedId, randomId, type Places, type Rule } from "./limits.js";
import { readDomain } from "./names.js";
import type { Previews } from "./previews.js";
import { answerQuestion, hasContent } from "./site-answer.js";
import { DEAL_RULES, removeDeals } from "./deals.js";
import { allResultIds, RESULTS, type Results } from "./results.js";
import {
  answerableContent,
  describeSite,
  factsFingerprint,
  HOLDS,
  isHeldByXvois,
  changedAfter,
  firstEnd,
  keepMatching,
  withPart,
  linksFingerprint,
  descriptionFingerprint,
  descriptionOf,
  offerItem,
  offerItemFingerprint,
  pageItem,
  proofOf,
  siteKey,
  SITES,
  validContent,
  waitingDescriptions,
  type Approvals,
  type Hold,
  type Situation,
  type SiteRecord,
} from "./site-record.js";
import { applyStatements, approvalInputSchema, isOwnerOffer, MAX_STATEMENTS } from "./statements.js";
import type { WebsiteReader } from "./website-reader.js";

export const QUEUE = "site_queue";
const ACCOUNTS = "site_accounts";
const HOUR_MS = 3_600_000;
const MAX_TRIES = 5;

/** `closed` stays after an account was deleted, so a request that was still running cannot make a site for it. */
type AccountSites = { domains: string[]; closed?: boolean };
export type QueueEntry = { siteId: string };

export interface SiteServiceOptions {
  store: Store;
  claims: SiteClaims;
  audit: AuditLog;
  contents: ContentStore;
  previews: Previews;
  reader: WebsiteReader;
  places: Places;
  results: Pick<Results, "read">;
  publicUrl: string;
  allowLoopback: boolean;
  now: () => number;
  /** The same selector that the live agent uses, so the owner sees the same answer. */
  model?: (seller: string) => ExcerptSelector;
}

export interface SiteTools {
  service: SiteService;
  /** Reads one website again and takes away the approvals that do not fit any more. */
  readAgain(record: SiteRecord, rules?: readonly Rule[]): Promise<{ record: SiteRecord; lost: number }>;
  look(record: SiteRecord): Promise<{ situation: Situation; content: SiteContent }>;
  removeAccountSites(accountId: string): Promise<void>;
}

const notFound = () => new XvoisError("NOT_FOUND", "There is no site with this domain in your account.");
const CHANGES = new Set<SiteAction>([
  "sites.create",
  "sites.verify",
  "sites.approve",
  "sites.publish",
  "sites.pause",
  "sites.refresh",
  "sites.updates",
  "sites.remove",
]);

export function createSiteService(options: SiteServiceOptions): SiteTools {
  const { store, claims, audit, contents, previews, reader, places, allowLoopback, now } = options;
  const iso = () => new Date(now()).toISOString();
  const nameOf = (input: string) => readDomain(input, { allowLoopback })?.domain;

  /**
   * Checks the right, does the work, and writes both a refusal and a change into the log of the account. What an agent does is
   * written by the agent API, which also sees the requests that never get here, so it is not written twice.
   */
  async function act<T>(
    actor: Actor,
    action: SiteAction,
    domain: string | undefined,
    work: () => Promise<T>,
    domainOf?: (result: T) => string,
  ): Promise<T> {
    const logged = actor.kind !== "agent";
    const entry = { actor, action, ...(domain ? { target: domain } : {}) };
    try {
      authorize(actor, action, { ...(domain ? { domain } : {}), now: now() });
      const result = await work();
      if (logged && CHANGES.has(action)) {
        // A new site has no name in the request, only in the answer.
        const target = domainOf?.(result);
        await audit.record({ ...entry, ...(target ? { target } : {}), result: "ok" });
      }
      return result;
    } catch (error) {
      const code = error instanceof XvoisError ? error.code : "ACTION_FAILED";
      const refused = code === "FORBIDDEN" || code === "STEP_UP_REQUIRED";
      if (logged && (refused || CHANGES.has(action))) {
        const problem = error instanceof XvoisError && typeof error.details.problem === "string" ? error.details.problem : code;
        // The reason of the failure matters more to the caller than a log that could not be written.
        await audit.record({ ...entry, result: refused ? "refused" : "failed", detail: problem }).catch((failure: unknown) => {
          console.error("the audit log could not be written", failure);
        });
      }
      throw error;
    }
  }

  /** The site of this account. Somebody else's site and no site at all look the same. */
  async function own(actor: Actor, input: string): Promise<SiteRecord> {
    const domain = nameOf(input);
    const record = domain && (await store.get<SiteRecord>(SITES, siteKey(actor.accountId, domain)));
    if (!record) throw notFound();
    return record;
  }

  const onOwnSite = <T>(actor: Actor, action: SiteAction, input: string, work: (record: SiteRecord) => Promise<T>) =>
    act(actor, action, nameOf(input), async () => work(await own(actor, input)));

  async function look(from: SiteRecord): Promise<{ situation: Situation; content: SiteContent }> {
    let record = from;
    for (let tries = 0; tries < MAX_TRIES; tries += 1) {
      const [ownership, hold, content] = await Promise.all([
        claims.owner(record.domain),
        store.get<Hold>(HOLDS, record.domain),
        contents.read(record.contentId),
      ]);
      if (content) return { situation: { record, ownership, hold }, content };
      // A new reading replaced this version in between.
      const current = await store.get<SiteRecord>(SITES, siteKey(record.accountId, record.domain));
      if (!current) throw notFound();
      record = current;
    }
    throw new XvoisError("STORE_CONFLICT", "The content of this site could not be read.");
  }

  async function summary(from: SiteRecord): Promise<SiteSummary> {
    const { situation, content } = await look(from);
    const { domain, host, name, updatedAt } = situation.record;
    return { domain, host, name, ...describeSite(situation, content, now()), updatedAt };
  }

  const instructions = async ({ accountId, siteUrl }: SiteRecord): Promise<ClaimInstructions> =>
    (await claims.instructions(accountId, siteUrl)) ?? (await claims.start(accountId, siteUrl));

  /** Approvals of an earlier ownership do not count, also not in what the owner sees. */
  const currentApprovals = ({ record, ownership }: Situation): SiteRecord =>
    record.approvals && ownership?.accountId === record.accountId && record.approvals.epoch === ownership.epoch
      ? record
      : { ...record, approvals: undefined };

  async function details(from: SiteRecord): Promise<SiteDetails> {
    const [{ situation, content }, claim] = await Promise.all([look(from), instructions(from)]);
    const { record, ownership } = situation;
    const { domain, host, name, updatedAt } = record;
    const current = currentApprovals(situation);
    const valid = validContent(current, content, now());
    const comparison = answerableContent(current, content, now()).comparison;
    const waiting = waitingDescriptions(current, content, now());
    const pages = new Set(valid.pages.map(({ url }) => url));
    const offers = new Set(valid.offers.map(({ id }) => id));
    const any = pages.size + offers.size + valid.facts.length > 0;
    const address = (site: string, path = "") => `${options.publicUrl}/agents/${site}${path}`;
    return {
      domain,
      host,
      name,
      ...describeSite(situation, content, now()),
      updatedAt,
      claim,
      ...(ownership?.accountId === record.accountId
        ? { ownership: { status: ownership.status, method: ownership.method, verifiedAt: ownership.verifiedAt } }
        : {}),
      pages: content.pages.map((page) => ({ ...pageItem(page), approved: pages.has(page.url) })),
      offers: content.offers.map((offer) => ({
        ...offerItem(offer, content.pages),
        ...(comparison?.[offer.id] ? { comparison: comparison[offer.id] } : {}),
        approved: offers.has(offer.id),
        ...(waiting.has(offer.id) ? { descriptionWaits: true as const } : {}),
      })),
      statements: record.approvals?.statements ?? [],
      ...(content.foundLinks ? { foundLinks: content.foundLinks } : {}),
      ...(content.manual ? { manual: true } : {}),
      readAt: record.readAt,
      automaticUpdates: record.updates !== "manual",
      ...(record.approvals?.hostedQuoteGrant ? { hostedQuoteKey: true as const } : {}),
      ...(any && record.approvals ? { approvedUntil: firstEnd(record.approvals).at } : {}),
      ...(record.approvals ? { approvedBefore: true as const } : {}),
      toCheck: {
        prices: waiting.size + (record.changed ? record.changed.count - (record.changed.pages ?? 0) : 0),
        pages: record.changed?.pages ?? 0,
      },
      // Quotes and key files name the exact host, so the addresses for programs do too.
      links: {
        page: address(domain),
        a2a: address(host, "/a2a"),
        card: address(host, "/agent-card.json"),
        keys: address(host, "/keys.json"),
      },
    };
  }

  /** Changes the newest version of a site, never an older copy. */
  function update(from: SiteRecord, change: (current: SiteRecord, hold: Hold | undefined) => SiteRecord): Promise<SiteRecord> {
    const id = siteKey(from.accountId, from.domain);
    return store.transaction(async (tx) => {
      const [current, hold] = await Promise.all([tx.get<SiteRecord>(SITES, id), tx.get<Hold>(HOLDS, from.domain)]);
      if (!current) throw notFound();
      const next = change(current, hold);
      tx.set(SITES, id, next);
      return next;
    });
  }

  async function readAgain(from: SiteRecord, rules: readonly Rule[] = []): Promise<{ record: SiteRecord; lost: number }> {
    const { situation, content: earlier } = await look(from);
    const before = situation.record;
    const approved = new Set(before.approvals?.offers.map(({ offerId }) => offerId));
    const needed = new Set([
      ...(before.approvals?.pages.map(({ url }) => url) ?? []),
      ...earlier.offers.filter(({ id }) => approved.has(id)).map(({ source }) => source.url),
    ]);
    if (rules.length > 0) await countUse(store, now(), rules);

    let content: SiteContent;
    try {
      content = await places.run(() => reader.read(before.siteUrl, { earlier, needed: [...needed] }));
      const { domain } = parseVerifiableSite(content.siteUrl, { allowLoopback });
      if (domain !== before.domain) throw new XvoisError("FETCH_FAILED", `This website now sends visitors to ${domain}.`);
    } catch (error) {
      if (!(error instanceof XvoisError) || error.code === "RATE_LIMITED") throw error;
      const reason = error.message;
      await update(before, (current) => ({ ...current, unread: { since: current.unread?.since ?? iso(), reason } }));
      throw error;
    }

    const id = siteKey(before.accountId, before.domain);
    const contentId = await contents.write(content, `site:${id}`);
    let outcome: { record: SiteRecord; lost: number; unused: string };
    try {
      outcome = await store.transaction(async (tx) => {
        const current = await tx.get<SiteRecord>(SITES, id);
        if (!current) throw notFound();
        // Another tab or the daily job read the website later than this.
        if (Date.parse(current.readAt) > Date.parse(content.readAt)) return { record: current, lost: 0, unused: contentId };
        const { unread: _unread, ...rest } = current;
        // The approvals of this moment, so one that was given during the reading is not lost.
        const kept = current.approvals && keepMatching(current.approvals, content.siteUrl, content);
        const lost = kept?.lost ?? 0;
        const lostPages = (kept?.lostPages ?? 0) + (current.changed?.pages ?? 0);
        const at = iso();
        const next: SiteRecord = {
          ...rest,
          siteUrl: content.siteUrl,
          host: new URL(content.siteUrl).hostname,
          contentId,
          readAt: content.readAt,
          updatedAt: at,
          ...(kept ? { approvals: kept.approvals } : {}),
          ...(lost > 0
            ? { changed: { at, count: lost + (current.changed?.count ?? 0), ...(lostPages > 0 ? { pages: lostPages } : {}) } }
            : {}),
        };
        tx.set(SITES, id, next);
        return { record: next, lost, unused: current.contentId };
      });
    } catch (error) {
      await contents.remove(contentId);
      throw error;
    }
    await contents.remove(outcome.unused);
    return { record: outcome.record, lost: outcome.lost };
  }

  /** The proof must hold now. Without it nobody can approve or publish in the name of this domain. */
  function requireProof(record: SiteRecord, ownership: Ownership | undefined, accepted: readonly string[]): Ownership {
    const proof = proofOf(record, ownership);
    if (ownership && accepted.includes(proof)) return ownership;
    const message =
      proof === "moved"
        ? "Another account proved this domain. Prove it again first."
        : proof === "none"
          ? "Prove that you control this domain first."
          : "The proof of this domain is gone. Put the line, record or file back, and check the domain again.";
    throw new XvoisError("DOMAIN_VERIFICATION_FAILED", message, { problem: "NOT_VERIFIED" });
  }

  function approvalsFor(
    record: SiteRecord,
    content: SiteContent,
    input: ApprovalInput,
    ownership: Ownership,
    claim: ClaimInstructions,
  ): Approvals {
    const at = iso();
    // From the same moment as `at`: a second look at the clock can be later, and then the approval is too long.
    const expiresAt = new Date(Date.parse(at) + MAX_APPROVAL_DAYS * DAY_MS).toISOString();
    const { siteUrl, host, accountId } = record;
    const common = {
      siteUrl,
      owner: accountId,
      domainVerification: {
        domain: host,
        method: ownership.method,
        tokenHash: hashVerificationToken(claim.dns.value.slice(DNS_VERIFICATION_PREFIX.length)),
        verifiedAt: ownership.verifiedAt,
      },
      now: at,
      expiresAt,
    };
    const stale = (what: string) =>
      new XvoisError("CONFLICT", `${what} changed since you opened this page. Look at the new version and approve again.`);

    const pages = [...new Map(input.pages.map((item) => [item.url, item])).values()].map((item) => {
      const page = content.pages.find(({ url }) => url === item.url);
      if (!page || sitePageFingerprint(page) !== item.fingerprint) throw stale(`The page ${item.url}`);
      return { url: page.url, approval: createPageApproval({ page, ...common }) };
    });

    const chosen = [...new Map(input.offers.map((item) => [item.id, item])).values()].map((item) => {
      const offer = content.offers.find(({ id }) => id === item.id);
      if (!offer || offerItemFingerprint(offer) !== item.fingerprint) throw stale(offer ? `The price of ${offer.title}` : "A price");
      if (!offerItem(offer, content.pages).approvable) {
        throw new XvoisError(
          "VALIDATION_FAILED",
          `The price of ${offer.title} depends on something, so it cannot be approved as one number.`,
        );
      }
      return [offer.id, item.comparison] as const;
    });
    const chosenById = new Map(chosen);
    const previous = new Map(
      record.approvals?.epoch === ownership.epoch ? record.approvals.offers.map((item) => [item.offerId, item]) : [],
    );

    // Saved as buyers get it, so the owner sees the real address when they look again.
    const statements = input.statements.map((item) => (item.kind === "link" ? { ...item, to: readBuyLink(item.to) } : item));
    const stated = applyStatements(content.offers, statements, { siteUrl, at, validUntil: expiresAt });
    const conflict = stated.conflicts[0];
    if (conflict) throw new XvoisError("CONFLICT", `${conflict.reason} Correct the website or your statement.`);
    // The approval covers the price with the statements in it, because that is what a quote will say.
    const offers = stated.offers
      .filter((offer) => isOwnerOffer(offer) || chosenById.has(offer.id))
      .map((offer) => {
        const description = descriptionFingerprint(offer);
        const before = previous.get(offer.id);
        const picked = chosenById.get(offer.id);
        const comparison = picked === undefined && before?.description === description ? before.comparison : picked;
        if (comparison && (!descriptionOf(offer) || !["once", "per_month"].includes(offer.price.billingUnit))) {
          throw new XvoisError("VALIDATION_FAILED", "Email comparison needs a package description and a one-time or monthly price.");
        }
        return {
          offerId: offer.id,
          approval: createOfferApproval({ offer, ...common }),
          ...(isOwnerOffer(offer) ? {} : { description }),
          ...(comparison ? { comparison } : {}),
        };
      });

    const has = (wanted: OwnerStatement["kind"]) => statements.some(({ kind }) => kind === wanted);
    return {
      epoch: ownership.epoch,
      approvedAt: at,
      expiresAt,
      pages,
      offers,
      statements,
      ...(has("fact")
        ? { facts: createApprovalRecord({ id: "owner_facts", version: "1", fingerprint: factsFingerprint(statements) }, common) }
        : {}),
      ...(has("link")
        ? { links: createApprovalRecord({ id: "owner_links", version: "1", fingerprint: linksFingerprint(statements) }, common) }
        : {}),
    };
  }

  async function approve(from: SiteRecord, raw: ApprovalInput): Promise<SiteRecord> {
    const parsed = approvalInputSchema.safeParse(raw);
    if (!parsed.success) throw new XvoisError("VALIDATION_FAILED", "The approval does not have the expected fields.");
    const { part, pages: chosenPages, offers: chosenOffers, statements, hostedQuoteKey } = parsed.data;
    const outside =
      (part === "prices" && (chosenPages.length > 0 || statements.some(({ kind }) => kind === "fact"))) ||
      (part === "pages" && (hostedQuoteKey !== undefined || chosenOffers.length > 0 || statements.some(({ kind }) => kind !== "fact")));
    if (outside) throw new XvoisError("VALIDATION_FAILED", `This approval is for ${part} only, but it holds something else.`);
    let record = from;
    for (let tries = 0; tries < MAX_TRIES; tries += 1) {
      const { situation, content } = await look(record);
      const seen = situation.record;
      const ownership = requireProof(seen, situation.ownership, ["verified", "missing"]);
      if (hostedQuoteKey === true && ownership.status !== "verified") {
        throw new XvoisError("CONFLICT", "Prove control of your domain before changing where buyers verify quotes.");
      }
      const approvals = approvalsFor(seen, content, parsed.data, ownership, await instructions(seen));
      const next = await update(seen, (current) => {
        // The website was read again in between, so the fingerprints must be compared with the new version.
        if (current.contentId !== seen.contentId) return current;
        const { changed: before, ...rest } = current;
        const changed = changedAfter(before, part);
        // The other part is taken from this moment, so another tab that has just saved it loses nothing.
        const { hostedQuoteGrant: _previous, ...merged } = withPart(current.approvals, approvals, part);
        const priorGrant = current.approvals?.epoch === ownership.epoch ? current.approvals.hostedQuoteGrant : undefined;
        const grant = (hostedQuoteKey ?? Boolean(priorGrant)) ? (priorGrant ?? randomUUID()) : undefined;
        if (merged.statements.length > MAX_STATEMENTS) {
          throw new XvoisError("VALIDATION_FAILED", `You can add ${MAX_STATEMENTS} things at most, prices and facts together.`);
        }
        return {
          ...rest,
          name: content.name,
          lookalike: content.lookalike,
          approvals: { ...merged, ...(grant ? { hostedQuoteGrant: grant } : {}) },
          ...(changed ? { changed } : {}),
          updatedAt: iso(),
        };
      });
      if (next.contentId === seen.contentId) return next;
      record = next;
    }
    throw new XvoisError("STORE_CONFLICT", "This site kept changing. Try again.");
  }

  async function publish(from: SiteRecord): Promise<SiteRecord> {
    const ownership = requireProof(from, await claims.recheck(from.domain), ["verified"]);
    const { situation, content } = await look(from);
    const record = currentApprovals({ ...situation, ownership });
    if (!hasContent(answerableContent(record, content, now()))) {
      throw new XvoisError("CONFLICT", "Approve at least one page, price or statement first.");
    }
    return update(from, (current, hold) => {
      const held = isHeldByXvois({ record: current, hold });
      if (held) {
        throw new XvoisError(
          "FORBIDDEN",
          held === "stopped"
            ? "XVOIS stopped this agent, so it cannot go live."
            : "XVOIS checks this name first, so it cannot go live yet.",
        );
      }
      return { ...current, wanted: "live", updatedAt: iso() };
    });
  }

  /** The claim goes away when another account proves the domain, or when it was never used. */
  function orNewToken(error: unknown): never {
    if (!(error instanceof XvoisError) || error.code !== "NOT_FOUND") throw error;
    throw new XvoisError("DOMAIN_VERIFICATION_FAILED", "This token does not count any more. Use the new one.", {
      problem: "TOKEN_EXPIRED",
    });
  }

  const verify: SiteService["verify"] = (actor, domain, method) =>
    onOwnSite(actor, "sites.verify", domain, async (record) => {
      // No new token here: the owner would only hear that a record is missing, and not that the old one ran out.
      const { epoch } = await claims.verify(record.accountId, record.siteUrl, method).catch(orNewToken);
      return details(
        await update(record, (current) => {
          const { approvals, ...rest } = current;
          if (!approvals || approvals.epoch === epoch) return { ...current, updatedAt: iso() };
          // Someone else had the domain in between, so the owner decides everything again.
          return { ...rest, wanted: "off", updatedAt: iso() };
        }),
      );
    });

  async function create(actor: Actor, previewId: string): Promise<SiteRecord> {
    const { accountId } = actor;
    const content = await previews.content(previewId);
    const { host, domain } = parseVerifiableSite(content.siteUrl, { allowLoopback });
    const id = siteKey(accountId, domain);
    const existing = await store.get<SiteRecord>(SITES, id);
    if (existing) return existing;

    await claims.start(accountId, content.siteUrl);
    const contentId = await contents.write(content, `site:${id}`);
    const at = iso();
    const record: SiteRecord = {
      accountId,
      domain,
      host,
      siteUrl: content.siteUrl,
      name: content.name,
      lookalike: content.lookalike,
      createdAt: at,
      updatedAt: at,
      wanted: "off",
      contentId,
      readAt: content.readAt,
      queueId: timedId(now() + DAY_MS, randomId()),
      mailed: [],
    };
    let made: SiteRecord;
    try {
      made = await store.transaction(async (tx) => {
        const [current, account] = await Promise.all([tx.get<SiteRecord>(SITES, id), tx.get<AccountSites>(ACCOUNTS, accountId)]);
        // A second click on the same button.
        if (current) return current;
        const domains = account?.domains ?? [];
        if (account?.closed) throw new XvoisError("FORBIDDEN", "This account was deleted.");
        if (domains.length >= MAX_DOMAINS_PER_ACCOUNT) {
          throw new XvoisError("RATE_LIMITED", `One account can set up ${MAX_DOMAINS_PER_ACCOUNT} domains. Remove one first.`);
        }
        tx.set(SITES, id, record);
        tx.set(ACCOUNTS, accountId, { ...account, domains: [...domains, domain] });
        const entry: QueueEntry = { siteId: id };
        tx.set(QUEUE, record.queueId, entry);
        return record;
      });
    } catch (error) {
      await Promise.all([contents.remove(contentId), claims.release(accountId, domain)]);
      throw error;
    }
    if (made.contentId !== contentId) await contents.remove(contentId);
    return made;
  }

  async function remove(record: SiteRecord): Promise<void> {
    const { accountId, domain } = record;
    // The domain first: when something fails after it, the site is off, still in the list, and can be removed again.
    await claims.release(accountId, domain);
    const id = siteKey(accountId, domain);
    // Before the site, so a try that stops here can be repeated.
    await removeDeals(store, id);
    const contentId = await store.transaction(async (tx) => {
      const [current, account] = await Promise.all([tx.get<SiteRecord>(SITES, id), tx.get<AccountSites>(ACCOUNTS, accountId)]);
      tx.set(ACCOUNTS, accountId, { ...account, domains: (account?.domains ?? []).filter((other) => other !== domain) });
      tx.delete(SITES, id);
      for (const day of allResultIds(id, now())) tx.delete(RESULTS, day);
      tx.delete(DEAL_RULES, id);
      if (current) tx.delete(QUEUE, current.queueId);
      return current?.contentId;
    });
    // Those that came in between.
    await removeDeals(store, id);
    if (contentId) await contents.remove(contentId);
  }

  async function sitesOf(accountId: string): Promise<SiteRecord[]> {
    const domains = [...((await store.get<AccountSites>(ACCOUNTS, accountId))?.domains ?? [])].sort();
    const records = await Promise.all(domains.map((domain) => store.get<SiteRecord>(SITES, siteKey(accountId, domain))));
    return records.filter((record) => record !== undefined);
  }

  const service: SiteService = {
    preview: (input) => previews.make(input),
    getPreview: (id) => previews.get(id),
    askPreview: (id, question) => previews.ask(id, question),

    create: (actor, previewId) =>
      act(
        actor,
        "sites.create",
        undefined,
        async () => details(await create(actor, previewId)),
        ({ domain }) => domain,
      ),

    async list(actor) {
      // An agent with a grant for some sites sees those, and not an error about the others.
      const all = actor.kind === "agent" ? { ...actor, domains: "all" as const } : actor;
      return act(all, "sites.read", undefined, async () => {
        const records = await sitesOf(actor.accountId);
        return Promise.all(records.filter(({ domain }) => isAllowed(actor, "sites.read", { domain, now: now() })).map(summary));
      });
    },

    get: (actor, domain) => onOwnSite(actor, "sites.read", domain, details),

    verify,

    async look(actor, domain, method) {
      // Only the authority of `verify` may do this, but an open page asks many times, so a look without a result is not logged.
      authorize(actor, "sites.verify", { domain: nameOf(domain) ?? domain, now: now() });
      const { accountId, siteUrl } = await own(actor, domain);
      const proof = await claims.look(accountId, siteUrl, method).catch(orNewToken);
      return proof.state === "present" ? { site: await verify(actor, domain, method) } : { problem: proof.problem };
    },

    approve: (actor, domain, input) => onOwnSite(actor, "sites.approve", domain, async (record) => details(await approve(record, input))),

    ask: (actor, domain, question) =>
      onOwnSite(actor, "sites.read", domain, async (record) => {
        const { situation, content } = await look(record);
        const approved = answerableContent(currentApprovals(situation), content, now());
        const { name } = situation.record;
        const answer = await answerQuestion(question, approved, name, options.model?.(situation.record.host)).catch(() =>
          answerQuestion(question, approved, name),
        );
        return { answered: answer.answered, text: answer.text, sources: answer.sources };
      }),

    publish: (actor, domain) => onOwnSite(actor, "sites.publish", domain, async (record) => details(await publish(record))),

    pause: (actor, domain) =>
      onOwnSite(actor, "sites.pause", domain, async (record) =>
        details(
          await update(record, (current) => (current.wanted === "live" ? { ...current, wanted: "paused", updatedAt: iso() } : current)),
        ),
      ),

    refresh: (actor, domain) =>
      onOwnSite(actor, "sites.refresh", domain, async (record) => {
        const message = "This website was read many times. Try again later.";
        const site = siteKey(record.accountId, record.domain);
        const rules: Rule[] = [
          { key: `refresh hour ${site}`, max: 10, windowMs: HOUR_MS, message },
          { key: `refresh day ${site}`, max: 40, windowMs: DAY_MS, message },
        ];
        return details((await readAgain(record, rules)).record);
      }),

    setAutomaticUpdates: (actor, domain, on) =>
      onOwnSite(actor, "sites.updates", domain, async (record) =>
        details(
          await update(record, ({ updates: _updates, ...current }) => ({
            ...current,
            ...(on ? {} : { updates: "manual" as const }),
            updatedAt: iso(),
          })),
        ),
      ),

    results: (actor, domain) =>
      onOwnSite(actor, "sites.results", domain, (record) => options.results.read(siteKey(record.accountId, record.domain))),

    remove: (actor, domain) => onOwnSite(actor, "sites.remove", domain, remove),
  };

  return {
    service,
    readAgain,
    look,
    async removeAccountSites(accountId) {
      await store.transaction(async (tx) => {
        const account = await tx.get<AccountSites>(ACCOUNTS, accountId);
        tx.set(ACCOUNTS, accountId, { domains: account?.domains ?? [], closed: true });
      });
      for (const record of await sitesOf(accountId)) await remove(record);
    },
  };
}
