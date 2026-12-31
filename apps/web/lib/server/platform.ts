import {
  type AgentTokenReader,
  type AuditLog,
  agentResources,
  type ClientDocuments,
  clientDocumentsFromEnv,
  createAccounts,
  createAuditLog,
  createDelegation,
  createMailerFromEnv,
  createSessions,
  createSignIn,
  type Delegation,
  type Mailer,
  removeExpiredSignInData,
  type SessionReader,
  type SignIn,
} from "@xvois/identity";
import { type SiteService, type Sites, testAidFromEnv } from "@xvois/onboarding";
import { createStoreFromEnv, type Store } from "@xvois/store";
import { createGuardedFetchPage, createGuardedFetchText, createTxtLookup, SiteClaims } from "@xvois/trust";
import { agentModelFromEnv } from "./agent-model";
import { type Api, createApi } from "./api";
import { createCheckoutAttribution } from "./checkout-attribution";
import { logError } from "./log";
import { createSitePictures, type SitePictures } from "./site-picture";
import { createSitesFromEnv } from "./sites";

/** Everything the pages and the agent API share. One per server. */
export interface Platform {
  publicUrl: string;
  store: Store;
  audit: AuditLog;
  claims: SiteClaims;
  api: Api;
  sessions: SessionReader;
  mailer: Mailer;
  /** For the routes of sign-in. Deleting an account also ends its grants, removes its sites and unlinks its purchases. */
  signIn: SignIn;
  agentTokens: AgentTokenReader;
  /** Grants of agents. `revokeAll` ends those of one account, and `removeExpired` is for the daily job. */
  delegation: Delegation;
  clients: ClientDocuments;
  sites: SiteService;
  /** Everything about sites that is not an action of their owner: live agents, reports, operator, daily job, account deletion. */
  siteTools: Sites;
  /** The pictures that websites chose for themselves, for the pages of their owners. */
  pictures: SitePictures;
  /** Picks quotes by meaning. Undefined while it is turned off. */
  agentModel: ReturnType<typeof agentModelFromEnv>;
  /** The daily job: removes what ran out, then the work for sites. Call it again while the answer has `more: true`. */
  daily(): ReturnType<Sites["daily"]>;
}

export function publicUrlFromEnv(env: Record<string, string | undefined> = process.env): string {
  return (env.XVOIS_PUBLIC_URL || "https://xvois.com").replace(/\/+$/, "");
}

export function createPlatform(env: NodeJS.ProcessEnv): Platform {
  const publicUrl = publicUrlFromEnv(env);
  const store = createStoreFromEnv(env);
  const audit = createAuditLog({ store });
  // Throws on a real server, so an aid for tests can never weaken a proof there.
  const { lookupTxt = createTxtLookup(), allowLoopback } = testAidFromEnv(env);
  const claims = new SiteClaims({
    store,
    lookupTxt,
    fetchText: createGuardedFetchText(),
    fetchPage: createGuardedFetchPage(),
    allowLoopback,
  });
  const accounts = createAccounts({ store });
  const sessions = createSessions({ store, accounts, publicUrl });
  const mailer = createMailerFromEnv(env, publicUrl);
  const delegation = createDelegation({ store, audit, resources: agentResources(publicUrl) });
  // One for the whole server, so live agents and owners who try their agent share the same limits.
  const agentModel = agentModelFromEnv(env, store);
  const siteTools = createSitesFromEnv(env, { store, claims, audit, mailer, publicUrl, allowLoopback, model: agentModel });
  // Agents lose their access first, so none of them acts while the sites go.
  const onDelete = [
    async (accountId: string) => void (await delegation.revokeAll(accountId)),
    (accountId: string) => siteTools.removeAccountSites(accountId),
    (accountId: string) => createCheckoutAttribution(store).forgetBuyer(accountId),
  ];
  const signIn = createSignIn({ env, publicUrl, store, accounts, sessions, mailer, onDelete });
  return {
    publicUrl,
    store,
    audit,
    claims,
    sessions,
    api: createApi({ publicUrl, sessions }),
    mailer,
    signIn,
    agentTokens: delegation,
    delegation,
    clients: clientDocumentsFromEnv(publicUrl, env),
    sites: siteTools.service,
    siteTools,
    pictures: createSitePictures({ allowLoopback }),
    agentModel,
    async daily() {
      // Cleaning up is not urgent, so a problem there never stops the work for owners.
      for (const clean of [() => removeExpiredSignInData(store), () => delegation.removeExpired()]) {
        await clean().catch((error: unknown) => logError("daily clean-up failed", error));
      }
      return siteTools.daily();
    },
  };
}

let shared: Platform | undefined;

export function getPlatform(): Platform {
  shared ??= createPlatform(process.env);
  return shared;
}

let problemLogged = false;

/** For the public agents, which also work from files alone. Says once in the log why the rest is off. */
export function platformIfReady(): Platform | undefined {
  try {
    return getPlatform();
  } catch (error) {
    if (!problemLogged) logError("accounts and sites are off", error);
    problemLogged = true;
    return undefined;
  }
}
