import {
  buyerDealStepSchema,
  type ConfirmPrice,
  createDeals,
  type DealRule,
  type Deals,
  type DealsOptions,
  dealEstimateSchema,
  dealTermsSchema,
  ownerDealStepSchema,
  testAidFromEnv,
} from "@xvois/onboarding";
import type { Account } from "@xvois/identity";
import { XvoisError } from "@xvois/shared";
import { offerFingerprint } from "@xvois/trust";
import { z } from "zod";
import { type Api, refuse } from "./api";
import { confirmPrice, signSellerQuote } from "./commerce";
import { logError } from "./log";
import { getPlatform } from "./platform";
import { getSellers, type SellerDirectory } from "./sellers";

type Handler = (request: Request) => Promise<Response>;
type NamedHandler = (request: Request, name: string) => Promise<Response>;

/** Off until the privacy page is published, because a deal holds the contact of a buyer. */
export const dealsOn = (env: Record<string, string | undefined> = process.env): boolean => env.XVOIS_DEALS === "true";

/** Signs with the key of exactly this site. A seller from a file with the same name has another key. */
export function signDealsWith(sellers: SellerDirectory, confirm?: ConfirmPrice): DealsOptions["sign"] {
  return async (site, draft) => {
    const seller = await sellers.find(site.host);
    if (seller?.siteId !== site.id || !seller.key || seller.quotesPaused) {
      throw new XvoisError("CONFIG_ERROR", `Deals of ${site.host} cannot be signed.`);
    }
    // A deal is made from the listed price, so that one is looked up on the website.
    const listed = site.approved().offers.find(({ id }) => id === draft.offer.id);
    if (!listed) throw new XvoisError("OFFER_INVALID", "The seller does not offer this price any more.");
    await confirm?.({ siteId: site.id, offerId: listed.id, fingerprint: offerFingerprint(listed) });
    return signSellerQuote(draft, seller.key);
  };
}

export interface DealsHttp {
  price: Handler;
  open: Handler;
  read: NamedHandler;
  change: NamedHandler;
  list: NamedHandler;
  saveRule: NamedHandler;
  removeRule: NamedHandler;
  decide: (request: Request, domain: string, id: string) => Promise<Response>;
}

const text = (max: number) => z.string().min(1).max(max);
/** Only the shape. The service checks the words and says what is wrong with them. */
const openBody = z.strictObject({
  domain: text(253),
  offerId: text(64),
  terms: dealTermsSchema,
  contact: z.string().max(600),
  name: text(200).optional(),
  note: text(2_000).optional(),
});
const decideBody = z.strictObject({ step: ownerDealStepSchema, seen: text(40) });

export function createDealsHttp({ api, deals }: { api: Api; deals: Deals }): DealsHttp {
  return {
    price: api.open({ body: dealEstimateSchema }, ({ body }) => deals.estimate(body)),
    open: api.open({ body: openBody }, ({ body, client }) => deals.open({ ...body, client })),
    read: (request, token) => api.open({}, () => deals.read(token))(request),
    change: (request, token) => api.open({ body: buyerDealStepSchema }, ({ body }) => deals.change(token, body))(request),

    list: (request, domain) => api.signedIn({}, ({ session }) => deals.list(session.actor, domain))(request),
    saveRule: (request, domain) =>
      api.signedIn({ body: z.record(z.string(), z.unknown()) }, async ({ session, body }) => {
        await deals.saveRule(session.actor, domain, body as unknown as DealRule);
        return { saved: true };
      })(request),
    removeRule: (request, domain) =>
      api.signedIn({ body: z.strictObject({ offerId: text(64) }) }, async ({ session, body }) => {
        await deals.removeRule(session.actor, domain, body.offerId);
        return { removed: true };
      })(request),
    decide: (request, domain, id) =>
      api.signedIn({ body: decideBody }, async ({ session, body }) => ({
        deal: await deals.decide(session.actor, domain, id, body.step, body.seen),
      }))(request),
  };
}

let sharedDeals: Deals | undefined;
let sharedHttp: DealsHttp | undefined;

/** Undefined while deals are turned off. */
export function getDeals(): Deals | undefined {
  if (!dealsOn()) return undefined;
  if (!sharedDeals) {
    const { store, siteTools, audit, mailer, publicUrl } = getPlatform();
    sharedDeals = createDeals({
      store,
      audit,
      mailer,
      publicUrl,
      live: siteTools.live,
      contactOf: async (accountId) => (await store.get<Account & Record<string, unknown>>("accounts", accountId))?.email,
      sign: signDealsWith(getSellers(), confirmPrice),
      allowLoopback: testAidFromEnv(process.env).allowLoopback,
      onError: (error) => logError("a mail about a deal was not sent", error),
    });
  }
  return sharedDeals;
}

/** Runs one route. While deals are off, it looks like a route that does not exist. */
export async function dealRoute(work: (http: DealsHttp) => Promise<Response>): Promise<Response> {
  try {
    const deals = getDeals();
    if (!deals) return refuse("NOT_FOUND", "There is nothing here.");
    sharedHttp ??= createDealsHttp({ api: getPlatform().api, deals });
    return await work(sharedHttp);
  } catch (error) {
    logError("deal request failed", error);
    return refuse("ACTION_FAILED", "Something went wrong. Try again later.", 500);
  }
}
