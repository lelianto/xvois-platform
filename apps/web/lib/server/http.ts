import {
  A2A_ERROR,
  A2aRpcError,
  buildAgentCard,
  createCommerceActions,
  defineA2aAction,
  handleA2aRequest,
  toAgentSkills,
  type A2aActionSet,
} from "@xvois/protocol-adapters";
import { XvoisError, type XvoisErrorCode, XVOIS_VERSION } from "@xvois/shared";
import { hashQuote, quoteSchema, verifyQuote } from "@xvois/trust";
import { z } from "zod";
import { createSellerAvailability } from "./seller-availability";
import { createSellerAgents, type SellerAgents } from "./agents";
import { getDeals } from "./deals";
import { readBody } from "./body";
import { buyerCheckoutClient, createBuyerCheckouts } from "./buyer-checkout";
import { createCheckoutAttribution } from "./checkout-attribution";
import { type Commerce, getCommerce } from "./commerce";
import { platformIfReady, publicUrlFromEnv } from "./platform";
import { type PublishedKey, publishedKey } from "./quote-desk";
import { countResult } from "./results";
import { clientAddress, createRateLimit } from "./rate-limit";
import { getSellers } from "./sellers";
import { configuredCheckoutPartners } from "./ucp-checkout";
import { logError } from "./log";

export interface CommerceHttp {
  quote(request: Request): Promise<Response>;
  /** The key that a page needs to check a quote, when its browser may not ask the website of the seller itself. */
  quoteKey(request: Request): Promise<Response>;
  agree(request: Request): Promise<Response>;
  a2a(request: Request): Promise<Response>;
  agentCard(): Response;
  /** The agents of single sellers, under `/agents`. */
  agents: {
    list(request: Request): Promise<Response>;
    card(request: Request, domain: string): Promise<Response>;
    keys(request: Request, domain: string, delegatedOnly?: boolean): Promise<Response>;
    a2a(request: Request, domain: string): Promise<Response>;
  };
}

export interface CommerceHttpOptions {
  commerce: Commerce;
  agents: SellerAgents;
  siteUrl: string;
  /** Reads the key on the website of a seller. */
  readKey?: (domain: string, keyId: string) => Promise<PublishedKey>;
  now?: () => number;
  /** Receives problems that the caller only sees as "Something went wrong". */
  onError?: (error: unknown) => void;
  buyerCheckout?: ReturnType<typeof createBuyerCheckouts>;
  buyerCheckoutClients?: string;
  buyerCheckoutStatus?: ReturnType<typeof createCheckoutAttribution>["buyerStatus"];
}

const HEADERS = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };

/** Errors the caller can act on. Any other error is a server problem and stays in the log. */
const STATUS: Partial<Record<XvoisErrorCode, number>> = {
  VALIDATION_FAILED: 400,
  INVALID_ARGUMENTS: 400,
  QUOTE_REQUEST_INVALID: 400,
  QUOTE_SIGNATURE_INVALID: 400,
  NOT_FOUND: 404,
  OFFER_STALE: 409,
  OFFER_INVALID: 409,
  QUOTE_EXPIRED: 409,
  QUOTE_OFFER_NOT_QUOTABLE: 422,
  SPENDING_LIMIT_EXCEEDED: 422,
  RATE_LIMITED: 429,
};

export const quoteBody = z.strictObject({
  seller: z.string().min(1).max(253),
  offerId: z.string().min(1).max(200),
  request: z.record(z.string(), z.unknown()).optional(),
});
export const agreeBody = z.strictObject({
  quote: z.record(z.string(), z.unknown()),
  buyerKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  acceptance: z.string().min(1).max(4_000),
});

function refuse(code: XvoisErrorCode, message: string, status = STATUS[code] ?? 500, headers?: Record<string, string>): Response {
  return Response.json({ error: { code, message } }, { status, headers: { ...HEADERS, ...headers } });
}

/** Lets pages on other sites call a POST route. No cookies are used, so any origin may ask. */
export function preflight(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      ...HEADERS,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, A2A-Version, Authorization",
      "Access-Control-Max-Age": "3600",
    },
  });
}

export function createCommerceHttp(options: CommerceHttpOptions): CommerceHttp {
  const { commerce, agents } = options;
  const onError = options.onError ?? ((error: unknown) => logError("commerce request failed", error));
  const ownOrigin = new URL(options.siteUrl).origin;
  /** Browsers name the page that asks. Another program could claim to be ours, so this is good enough for numbers only. */
  const sourceOf = (request: Request) => (request.headers.get("origin") === ownOrigin ? "page" : "agent");
  const limit = createRateLimit({ perClient: 30, total: 600, windowMs: 60_000, now: options.now });

  const { actions, ...tasks } = createCommerceActions({
    listOffers: commerce.listOffers,
    requestQuote: (input) => commerce.requestQuote(input),
    // Orders need a firm quote and a signed-in person who approves. XVOIS has neither yet, so none are taken.
    ordersEnabled: false,
    findBuyer: async () => undefined,
    orders: { place: noOrders, get: noOrders, act: noOrders },
  });
  const checkout = options.buyerCheckout;
  if (checkout && options.buyerCheckoutClients) {
    actions.push(
      defineA2aAction({
        id: "prepare_checkout",
        name: "Request a checkout approval link",
        description: "For registered Buyer Agents. Returns a link where the buyer signs in and approves the exact seller quote.",
        tags: ["commerce", "checkout"],
        input: z.strictObject({ seller: z.string().max(253), quote: quoteSchema }),
        async run({ seller, quote }, call) {
          const buyerAgent = buyerCheckoutClient(options.buyerCheckoutClients, call.header("Authorization"), seller);
          if (!buyerAgent)
            throw new A2aRpcError(
              A2A_ERROR.invalidParams,
              "This buyer agent is not authorized for the seller.",
              "BUYER_AUTH_REQUIRED",
              401,
            );
          const partners = configuredCheckoutPartners();
          const partner = Object.hasOwn(partners, seller) ? partners[seller] : undefined;
          const file = partner && !partner.sandbox ? await agents.keys(seller) : undefined;
          const key = file?.keys.find(({ kid }) => kid === quote.signature.keyId);
          const publicKey =
            key && file && (file.verification === "xvois" ? key.x : await (options.readKey ?? publishedKey)(seller, key.kid));
          if (
            !publicKey ||
            !partner ||
            !verifyQuote(quote, {
              publicKey,
              now: new Date(options.now?.() ?? Date.now()),
              expected: { domain: seller, offerId: partner.offer },
            }).valid
          )
            throw new A2aRpcError(
              A2A_ERROR.invalidParams,
              "An active signed quote for a connected seller is required.",
              "CHECKOUT_QUOTE_INVALID",
            );
          const intent = await checkout.prepare(
            {
              buyerAgent: buyerAgent.id,
              independent: buyerAgent.independent,
              seller,
              messageId: call.messageId,
              quoteHash: hashQuote(quote),
            },
            quote.validUntil,
            quote,
          );
          if (!intent)
            throw new A2aRpcError(A2A_ERROR.invalidParams, "This messageId was already used with another quote.", "MESSAGE_ID_REUSED");
          return {
            data: {
              approvalId: intent.id,
              approvalUrl: `${options.siteUrl}/checkout/approve?id=${intent.id}`,
              expiresAt: intent.expiresAt,
            },
          };
        },
      }),
    );
    const buyerStatus = options.buyerCheckoutStatus;
    if (buyerStatus)
      actions.push(
        defineA2aAction({
          id: "get_checkout_status",
          name: "Read checkout status",
          description: "Read a checkout started by this registered Buyer Agent.",
          tags: ["commerce", "checkout"],
          input: z.strictObject({ seller: z.string().max(253), approvalId: z.uuid() }),
          async run({ seller, approvalId }, call) {
            const buyerAgent = buyerCheckoutClient(options.buyerCheckoutClients, call.header("Authorization"), seller);
            if (!buyerAgent)
              throw new A2aRpcError(
                A2A_ERROR.invalidParams,
                "This buyer agent is not authorized for the seller.",
                "BUYER_AUTH_REQUIRED",
                401,
              );
            const status = await buyerStatus(seller, approvalId, buyerAgent.id);
            if (status) return { data: status };
            const intent = await checkout.read(approvalId);
            if (intent?.buyerAgent === buyerAgent.id && intent.seller === seller) return { data: { status: "awaiting_approval" } };
            throw new A2aRpcError(A2A_ERROR.invalidParams, "This approval link is unknown or expired.", "APPROVAL_NOT_FOUND");
          },
        }),
      );
  }

  function slowDown(request: Request): Response | undefined {
    const wait = limit(clientAddress(request.headers));
    if (wait === 0) return undefined;
    return refuse("RATE_LIMITED", "Too many requests. Try again shortly.", 429, { "Retry-After": String(wait) });
  }

  async function answer<T>(request: Request, schema: z.ZodType<T>, work: (body: T) => Promise<unknown>): Promise<Response> {
    const slowed = slowDown(request);
    if (slowed) return slowed;
    if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? "")) {
      return refuse("VALIDATION_FAILED", "Send the request as application/json.", 415);
    }
    const text = await readBody(request);
    if (text === undefined) return refuse("VALIDATION_FAILED", "The request is too large.", 413);
    let body: T;
    try {
      body = schema.parse(JSON.parse(text));
    } catch {
      return refuse("VALIDATION_FAILED", "The request does not have the expected fields.");
    }
    try {
      return Response.json(await work(body), { headers: HEADERS });
    } catch (error) {
      if (error instanceof XvoisError && STATUS[error.code]) return refuse(error.code, error.message);
      return serverProblem(error);
    }
  }

  function serverProblem(error: unknown): Response {
    onError(error);
    return refuse("ACTION_FAILED", "Something went wrong. Try again later.", 500);
  }

  const noAgent = () => refuse("NOT_FOUND", "XVOIS has no live agent for this domain.");

  async function show(request: Request, read: () => Promise<object | undefined>, headers: HeadersInit = HEADERS): Promise<Response> {
    const slowed = slowDown(request);
    if (slowed) return slowed;
    try {
      const found = await read();
      return found ? Response.json(found, { headers }) : noAgent();
    } catch (error) {
      return serverProblem(error);
    }
  }

  async function answerA2a(request: Request, set: A2aActionSet): Promise<Response> {
    const text = await readBody(request);
    if (text === undefined) return refuse("VALIDATION_FAILED", "The request is too large.", 413);
    const { status, body } = await handleA2aRequest({
      body: text,
      headers: request.headers,
      actions: set,
      signal: request.signal,
      onError,
    });
    return body === null ? new Response(null, { status, headers: HEADERS }) : Response.json(body, { status, headers: HEADERS });
  }

  return {
    quote: (request) => answer(request, quoteBody, async (body) => ({ quote: await commerce.requestQuote(body, sourceOf(request)) })),
    quoteKey: (request) =>
      show(request, async () => {
        const domain = new URL(request.url).searchParams.get("seller") ?? "";
        const file = await agents.keys(domain);
        const [key] = file?.keys ?? [];
        if (!file || !key) return undefined;
        // The owner let XVOIS publish this key. Any other key counts only when the seller's own website lists it.
        if (file.verification === "xvois") return { keyId: key.kid, from: "xvois", publicKey: key.x };
        const publicKey = await (options.readKey ?? publishedKey)(file.domain, key.kid);
        return { keyId: key.kid, from: "seller", ...(publicKey ? { publicKey } : { missing: publicKey === false }) };
      }),
    agree: (request) => answer(request, agreeBody, (body) => commerce.agree(body)),
    a2a: async (request) => slowDown(request) ?? (await answerA2a(request, { actions, ...tasks })),
    agents: {
      list: (request) => show(request, async () => ({ agents: await agents.list() })),
      card: (request, domain) => show(request, () => agents.card(domain)),
      keys: (request, domain, delegatedOnly) =>
        show(
          request,
          async () => {
            const file = await agents.keys(domain);
            if (!file || (delegatedOnly && file.verification !== "xvois")) return undefined;
            return { keys: file.keys };
          },
          { ...HEADERS, "Content-Type": "application/jwk-set+json" },
        ),
      async a2a(request, domain) {
        const slowed = slowDown(request);
        if (slowed) return slowed;
        try {
          const found = await agents.actions(domain, sourceOf(request));
          return found ? await answerA2a(request, found) : noAgent();
        } catch (error) {
          return serverProblem(error);
        }
      },
    },
    agentCard: () =>
      Response.json(
        buildAgentCard({
          name: "XVOIS",
          description: "Lists offers of connected sellers and returns signed quotes that a buyer can check with the seller's public key.",
          version: XVOIS_VERSION,
          endpointUrl: `${options.siteUrl}/a2a`,
          skills: toAgentSkills(actions.filter((action) => !action.tags.includes("order"))),
        }),
        { headers: HEADERS },
      ),
  };
}

async function noOrders(): Promise<never> {
  throw new XvoisError("FORBIDDEN", "Orders are turned off.");
}

let shared: CommerceHttp | undefined;
let sellerAgents: ReturnType<typeof createSellerAgents> | undefined;

export function getSellerAgents(): ReturnType<typeof createSellerAgents> {
  sellerAgents ??= createSellerAgents({
    sellers: getSellers(),
    commerce: getCommerce(),
    siteUrl: publicUrlFromEnv(),
    count: countResult,
    model: platformIfReady()?.agentModel,
    deals: getDeals,
    sellerAvailability: createSellerAvailability(process.env.XVOIS_SELLER_AVAILABILITY_URLS),
  });
  return sellerAgents;
}

export function getCommerceHttp(): CommerceHttp {
  if (shared) return shared;
  // A test server names its own address, so the cards it shows point to itself.
  const siteUrl = publicUrlFromEnv();
  const commerce = getCommerce();
  const platform = process.env.XVOIS_BUYER_CHECKOUT_CLIENTS ? platformIfReady() : undefined;
  shared = createCommerceHttp({
    commerce,
    agents: getSellerAgents(),
    siteUrl,
    ...(platform && {
      buyerCheckout: createBuyerCheckouts(platform.store),
      buyerCheckoutClients: process.env.XVOIS_BUYER_CHECKOUT_CLIENTS,
      buyerCheckoutStatus: createCheckoutAttribution(platform.store).buyerStatus,
    }),
  });
  return shared;
}
