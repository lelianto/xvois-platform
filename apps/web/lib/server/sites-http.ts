import { createHash, timingSafeEqual } from "node:crypto";
import { approvalInputSchema, type SiteService, type Sites } from "@xvois/onboarding";
import { XvoisError } from "@xvois/shared";
import { DOMAIN_VERIFICATION_METHODS } from "@xvois/trust";
import { z } from "zod";
import { type Api, refuse } from "./api";
import { readBody } from "./body";
import { createCheckoutAttribution } from "./checkout-attribution";
import { getPlatform } from "./platform";
import { logError, logInfo } from "./log";
import { checkPublishedAgentCard } from "./published-agent-card";
import { pictureResponse, type SitePictures } from "./site-picture";
import { configuredCheckoutPartners } from "./ucp-checkout";
import { reconcileCheckoutBatch } from "./ucp-reconciliation";

type Handler = (request: Request) => Promise<Response>;
type NamedHandler = (request: Request, name: string) => Promise<Response>;

export interface SitesHttp {
  preview: Handler;
  getPreview: NamedHandler;
  askPreview: NamedHandler;
  list: Handler;
  create: Handler;
  get: NamedHandler;
  remove: NamedHandler;
  verify: NamedHandler;
  look: NamedHandler;
  checkAgentCard: NamedHandler;
  approve: NamedHandler;
  ask: NamedHandler;
  publish: NamedHandler;
  pause: NamedHandler;
  refresh: NamedHandler;
  updates: NamedHandler;
  results: NamedHandler;
  picture: NamedHandler;
  report: Handler;
  click: Handler;
}

const question = z.strictObject({ question: z.string().trim().min(1).max(1_000) });
const reason = z.string().trim().min(1).max(1_000);

/** Never takes a token: that one is made here and stays here. */
const proofMethod = z.strictObject({ method: z.enum(DOMAIN_VERIFICATION_METHODS) });

/** The routes that the pages call. The service checks the rights, so nothing here decides who may do what. */
export function createSitesHttp(options: {
  api: Api;
  sites: SiteService;
  report: Sites["report"];
  click: Sites["click"];
  pictures: SitePictures;
  checkoutResults?: (domain: string, since: string) => Promise<NonNullable<Awaited<ReturnType<SiteService["results"]>>["checkout"]>>;
}): SitesHttp {
  const { api, sites, report, click, pictures } = options;
  return {
    preview: api.open(
      { body: z.strictObject({ url: z.string().min(1).max(2_000), manual: z.literal(true).optional() }) },
      ({ body, client }) => sites.preview({ url: body.url, client, ...(body.manual ? { manual: true } : {}) }),
    ),
    getPreview: (request, id) => api.open({}, () => sites.getPreview(id))(request),
    askPreview: (request, id) => api.open({ body: question }, ({ body }) => sites.askPreview(id, body.question))(request),

    list: api.signedIn({}, async ({ session }) => ({ sites: await sites.list(session.actor) })),
    create: api.signedIn({ body: z.strictObject({ previewId: z.string().min(1).max(200) }) }, ({ session, body }) =>
      sites.create(session.actor, body.previewId),
    ),
    get: (request, domain) => api.signedIn({}, ({ session }) => sites.get(session.actor, domain))(request),
    remove: (request, domain) =>
      api.signedIn({}, async ({ session }) => {
        await sites.remove(session.actor, domain);
        return { removed: true };
      })(request),
    verify: (request, domain) =>
      api.signedIn({ body: proofMethod }, ({ session, body }) => sites.verify(session.actor, domain, body.method))(request),
    look: (request, domain) =>
      api.signedIn({ body: proofMethod }, ({ session, body }) => sites.look(session.actor, domain, body.method))(request),
    checkAgentCard: (request, domain) =>
      api.signedIn({}, async ({ session }) => {
        const site = await sites.get(session.actor, domain);
        return site.state === "live" ? checkPublishedAgentCard(site.host, site.links.a2a) : { ready: false };
      })(request),
    approve: (request, domain) =>
      api.signedIn({ body: approvalInputSchema }, ({ session, body }) => sites.approve(session.actor, domain, body))(request),
    ask: (request, domain) =>
      api.signedIn({ body: question }, ({ session, body }) => sites.ask(session.actor, domain, body.question))(request),
    publish: (request, domain) => api.signedIn({}, ({ session }) => sites.publish(session.actor, domain))(request),
    pause: (request, domain) => api.signedIn({}, ({ session }) => sites.pause(session.actor, domain))(request),
    refresh: (request, domain) => api.signedIn({}, ({ session }) => sites.refresh(session.actor, domain))(request),
    updates: (request, domain) =>
      api.signedIn({ body: z.strictObject({ automatic: z.boolean() }) }, ({ session, body }) =>
        sites.setAutomaticUpdates(session.actor, domain, body.automatic),
      )(request),

    results: (request, domain) =>
      api.signedIn({}, async ({ session }) => {
        const results = await sites.results(session.actor, domain);
        const checkout = await options.checkoutResults?.(domain.trim().toLowerCase(), results.since);
        return { ...results, ...(checkout && { checkout }) };
      })(request),

    picture: (request, domain) =>
      api.signedIn({}, async ({ session }) => {
        const { host, pages } = await sites.get(session.actor, domain);
        const origin = pages[0] ? new URL(pages[0].url).origin : `https://${host}`;
        return pictureResponse(() => pictures.read(origin));
      })(request),

    report: api.open({ body: z.strictObject({ domain: z.string().trim().min(1).max(253), reason }) }, async ({ body, client }) => {
      await report({ ...body, client });
      return { received: true };
    }),
    click: api.open({ body: z.strictObject({ domain: z.string().trim().min(1).max(253) }) }, async ({ body, client }) => {
      await click({ ...body, client });
      return { received: true };
    }),
  };
}

export interface OperationHttp {
  daily: Handler;
  decide: NamedHandler;
}

const MIN_SECRET = 32;
const decision = z.strictObject({ action: z.enum(["stop", "allow", "hide", "show"]), reason });

/**
 * The routes that XVOIS itself calls. They have no origin and no session, only a secret. Without the right one they look like
 * a route that does not exist.
 */
export function createOperationHttp(options: {
  env: Record<string, string | undefined>;
  tools: () => { daily: Sites["daily"]; decide: Sites["decide"]; glances: Pick<Sites["glances"], "hide"> };
  checkout?: () => ReturnType<typeof reconcileCheckoutBatch>;
  onError?: (error: unknown) => void;
}): OperationHttp {
  const { env, tools } = options;
  const onError = options.onError ?? ((error: unknown) => logError("internal request failed", error));
  const hash = (text: string) => createHash("sha256").update(text).digest();

  async function run(name: string, request: Request, work: () => Promise<object>): Promise<Response> {
    const secret = env[name]?.trim() ?? "";
    if (secret && secret.length < MIN_SECRET) onError(new Error(`${name} needs ${MIN_SECRET} characters or more, so its route is off.`));
    const given = /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
    const right = timingSafeEqual(hash(given), hash(secret));
    if (!right || secret.length < MIN_SECRET) return refuse("NOT_FOUND", "There is nothing here.");
    try {
      return Response.json(await work(), { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      if (error instanceof XvoisError && ["VALIDATION_FAILED", "INVALID_URL"].includes(error.code))
        return refuse(error.code, error.message);
      onError(error);
      return refuse("ACTION_FAILED", "Something went wrong. The log has the reason.", 500);
    }
  }

  return {
    daily: (request) =>
      run("XVOIS_JOB_TOKEN", request, async () => {
        const [result, checkout] = await Promise.all([
          tools().daily(),
          options.checkout?.().catch((error: unknown) => {
            onError(error);
            return undefined;
          }),
        ]);
        const report = { ...result, ...(checkout && { checkout }) };
        logInfo("sites daily batch completed", env, {
          ...result,
          ...(checkout && {
            checkoutChecked: checkout.checked,
            checkoutVerified: checkout.verified,
            checkoutClosed: checkout.closed,
            checkoutRetry: checkout.retry,
          }),
        });
        return report;
      }),
    decide: (request, domain) =>
      run("XVOIS_OPERATOR_TOKEN", request, async () => {
        const text = await readBody(request);
        let input: z.infer<typeof decision>;
        try {
          input = decision.parse(JSON.parse(text ?? ""));
        } catch {
          throw new XvoisError("VALIDATION_FAILED", 'Send {"action": "stop", "allow", "hide" or "show", "reason": "..."} as JSON.');
        }
        const { action, reason } = input;
        // `hide` and `show` are about the search only. An agent of that website goes on.
        if (action === "hide" || action === "show") return tools().glances.hide({ domain, hidden: action === "hide", reason });
        return tools().decide({ domain, action, reason });
      }),
  };
}

let shared: SitesHttp | undefined;
let operation: OperationHttp | undefined;

/** Runs one route. A server that is not set up right gives the same form of error as every other problem. */
export async function siteRoute(work: (http: SitesHttp) => Promise<Response>): Promise<Response> {
  try {
    if (!shared) {
      const { api, sites, siteTools, pictures, store } = getPlatform();
      const attribution = createCheckoutAttribution(store);
      shared = createSitesHttp({
        api,
        sites,
        report: siteTools.report,
        click: siteTools.click,
        pictures,
        async checkoutResults(domain, since) {
          const partners = configuredCheckoutPartners();
          const partner = Object.hasOwn(partners, domain) ? partners[domain] : undefined;
          return {
            status: !partner ? "setup_required" : partner.sandbox ? "sandbox" : "connected",
            verifiedOrders: await attribution.successful({ seller: domain, from: since, until: new Date().toISOString() }),
          };
        },
      });
    }
    return await work(shared);
  } catch (error) {
    logError("site request failed", error);
    return refuse("ACTION_FAILED", "Something went wrong. Try again later.", 500);
  }
}

function operationTools() {
  const { daily, siteTools } = getPlatform();
  return { daily, decide: siteTools.decide, glances: siteTools.glances };
}

export function getOperationHttp(): OperationHttp {
  operation ??= createOperationHttp({
    env: process.env,
    tools: operationTools,
    checkout: () => reconcileCheckoutBatch(getPlatform().store),
  });
  return operation;
}
