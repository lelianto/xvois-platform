import { XvoisError } from "@xvois/shared";
import type { Actor, AgentScope } from "./contract.js";

/** A step that is hard to undo needs a sign-in that is at most this old. */
export const STEP_UP_MS = 10 * 60_000;

interface Rule {
  /** The scope that lets an agent do it. Without one, only a person can. */
  scope?: AgentScope;
  /** A scheduled job may do it. */
  system?: true;
  stepUp?: true;
}

const RULES = {
  "sites.read": { scope: "sites:read", system: true },
  "sites.refresh": { scope: "sites:refresh", system: true },
  "sites.pause": { scope: "sites:pause", system: true },
  "sites.create": {},
  "sites.verify": {},
  "sites.approve": {},
  "sites.publish": {},
  "sites.results": {},
  "sites.updates": {},
  "sites.deals": {},
  "sites.remove": { stepUp: true },
  "agents.authorize": { stepUp: true },
  "account.manage": { stepUp: true },
} as const satisfies Record<string, Rule>;

export type SiteAction = keyof typeof RULES;
export const SITE_ACTIONS = Object.keys(RULES) as SiteAction[];

/**
 * The only place that decides what an actor may do. It does not check who owns a site: the caller looks up the site of
 * `actor.accountId`. Throws `FORBIDDEN`, or `STEP_UP_REQUIRED` when the person must sign in again.
 */
export function authorize(actor: Actor, action: SiteAction, options: { domain?: string; now?: number } = {}): void {
  const rule: Rule | undefined = Object.hasOwn(RULES, action) ? RULES[action] : undefined;
  if (!rule) throw new XvoisError("FORBIDDEN", "This action is not allowed.");
  if (actor.kind === "human") {
    const age = (options.now ?? Date.now()) - actor.authenticatedAt;
    if (rule.stepUp && !(age >= 0 && age <= STEP_UP_MS)) {
      throw new XvoisError("STEP_UP_REQUIRED", "Confirm that it is you to continue.");
    }
    return;
  }
  if (actor.kind === "system") {
    if (!rule.system) throw new XvoisError("FORBIDDEN", "Only a person can do this.");
    return;
  }
  if (!rule.scope) throw new XvoisError("FORBIDDEN", "Only a person can do this. An agent cannot get this right.");
  if (!actor.scopes.includes(rule.scope)) throw new XvoisError("FORBIDDEN", `This agent does not have the right ${rule.scope}.`);
  const { domain } = options;
  if (actor.domains !== "all" && (domain === undefined || !actor.domains.includes(domain))) {
    throw new XvoisError("FORBIDDEN", "This agent has no right for this site.");
  }
}

export function isAllowed(...input: Parameters<typeof authorize>): boolean {
  try {
    authorize(...input);
    return true;
  } catch {
    return false;
  }
}
