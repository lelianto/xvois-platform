import type { AgentScope, AuditEntry } from "@xvois/identity/contract";

const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" });
const MOMENT = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" });

const format = (formatter: Intl.DateTimeFormat, value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "an unknown date" : formatter.format(date);
};

export const day = (value: string) => format(DAY, value);
export const moment = (value: string) => format(MOMENT, value);

/** What each right means for the owner. */
export const SCOPE_TEXT: Record<AgentScope, string> = {
  "sites:read": "See your sites: their state, their content and their prices",
  "sites:refresh": "Ask XVOIS to read your website again",
  "sites:pause": "Take an agent of yours offline. Only you can put it back online",
};

/** The same for every agent, whatever it was allowed. See ADR-008. */
export const NEVER_TEXT =
  "It can never approve content or prices, put an agent online, prove or remove a site, change your account, give access to others, or spend money.";

export const scopeText = (scope: string) => (Object.hasOwn(SCOPE_TEXT, scope) ? SCOPE_TEXT[scope as AgentScope] : scope);

export const domainsText = (domains: "all" | readonly string[]) =>
  domains === "all" ? "All your sites, also ones you add later" : domains.length ? domains.join(", ") : "No site";

/** What was done, and the same for a step that was only tried. `{}` is the site, the agent or the assistant it was about. */
const STEPS: Record<string, { did: string; to?: string }> = {
  "session.created": { did: "signed in" },
  "session.refreshed": { did: "confirmed who you are" },
  "session.ended": { did: "signed out a device" },
  "account.created": { did: "created this account" },
  "account.deleted": { did: "deleted this account", to: "delete this account" },
  "identity.linked": { did: "connected Google to this account" },
  "passkey.added": { did: "added a passkey", to: "add a passkey" },
  "passkey.removed": { did: "removed a passkey", to: "remove a passkey" },
  "grant.created": { did: "gave {} access", to: "give {} access" },
  "grant.declined": { did: "refused access for {}" },
  "grant.revoked": { did: "disconnected {}", to: "disconnect {}" },
  "grant.rotated": { did: "made a new secret for {}", to: "make a new secret for {}" },
  "grant.token": { did: "signed in", to: "sign in" },
  "sites.read": { did: "looked at {}", to: "look at {}" },
  "sites.create": { did: "added {}", to: "add {}" },
  "sites.verify": { did: "proved who owns {}", to: "prove who owns {}" },
  "sites.approve": { did: "approved content for {}", to: "approve content for {}" },
  "sites.publish": { did: "put the agent of {} online", to: "put the agent of {} online" },
  "sites.pause": { did: "took the agent of {} offline", to: "take the agent of {} offline" },
  "sites.refresh": { did: "read {} again", to: "read {} again" },
  "sites.updates": { did: "changed the automatic updates of {}", to: "change the automatic updates of {}" },
  "sites.deals": { did: "changed a deal or a deal rule of {}", to: "change a deal of {}" },
  "sites.remove": { did: "removed {}", to: "remove {}" },
};

/** An assistant is named by an `https:` address. The host is enough for people. */
const hostOf = (value: string | undefined) =>
  value && /^https:\/\//i.test(value) && URL.canParse(value) ? new URL(value).host : undefined;

/**
 * One plain sentence. `names` maps a grant id to the name of its agent. Ids are never shown, and an action that is new here
 * is still readable.
 */
export function activityText(entry: AuditEntry, names: ReadonlyMap<string, string>): string {
  const { actor, action, target, detail, result } = entry;
  if (action === "signin.failed") return "A sign-in to this account did not work.";
  const agent = names.get(actor.grantId ?? "") ?? hostOf(actor.clientId) ?? "An agent";
  if (action === "grant.revoked" && actor.kind === "agent") return `The access of ${agent} ended.`;
  const who = actor.kind === "human" ? "You" : actor.kind === "system" ? "XVOIS" : agent;
  const domain = target && /^[^\s/]+\.[^\s/]+$/.test(target) ? target : undefined;
  const about = action.startsWith("grant.") ? (names.get(target ?? "") ?? hostOf(detail) ?? "an agent") : (domain ?? "your sites");
  const step = Object.hasOwn(STEPS, action) ? STEPS[action] : undefined;
  if (step && result === "ok") {
    if (action === "session.ended" && target === "others") return `${who} signed out all other devices.`;
    return `${who} ${step.did.replace("{}", about)}.`;
  }
  if (step?.to) {
    const end =
      detail === "STEP_UP_REQUIRED" ? "had to sign in again first" : result === "refused" ? "it was not allowed" : "it did not work";
    return `${who} tried to ${step.to.replace("{}", about)}, but ${end}.`;
  }
  const words = action.replace(/[._-]+/g, " ");
  return `${who}: ${words}${domain ? ` (${domain})` : ""}, ${{ ok: "done", refused: "not allowed", failed: "did not work" }[result]}.`;
}
