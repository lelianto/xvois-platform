import { AGENT_SCOPES, type AgentScope } from "@xvois/identity";
import { XVOIS_VERSION } from "@xvois/shared";
import { quoteSchema } from "@xvois/trust";
import { z } from "zod";
import { checkoutStatusAnswer, checkoutStatusInput } from "./checkout-status";
import { agreeBody, quoteBody } from "./http";
import { SCOPE_TEXT } from "./oauth-http";

/**
 * OpenAPI 3.1 for programs outside of XVOIS. Bodies come from the schemas that check them. Routes that only the pages of
 * XVOIS may call are left out, because they refuse everybody else.
 */

type Schema = Record<string, unknown>;

function schemaOf(type: z.ZodType, io: "input" | "output" = "output"): Schema {
  const { $schema: _dialect, ...schema } = z.toJSONSchema(type, { io });
  return schema;
}

const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });
const text = (description?: string): Schema => ({ type: "string", ...(description ? { description } : {}) });
const time = (description?: string): Schema => ({ type: "string", format: "date-time", ...(description ? { description } : {}) });
const address: Schema = { type: "string", format: "uri" };
const flag = (description?: string): Schema => ({ type: "boolean", ...(description ? { description } : {}) });
const array = (items: Schema): Schema => ({ type: "array", items });
/** Every field is there unless its name is in `optional`. */
const object = (properties: Record<string, Schema>, optional: string[] = []): Schema => ({
  type: "object",
  properties,
  required: Object.keys(properties).filter((name) => !optional.includes(name)),
});

const json = (schema: Schema, example?: unknown) => ({
  "application/json": { schema, ...(example === undefined ? {} : { example }) },
});
const answer = (description: string, schema: Schema) => ({ description, content: json(schema) });
const problem = (name: string) => ({ $ref: `#/components/responses/${name}` });

const domain = {
  name: "domain",
  in: "path",
  required: true,
  description: "The domain of the website",
  schema: { type: "string", examples: ["shop.example"] },
};

const siteSummary = {
  domain: text(),
  host: text("The host that is read, for example www.shop.example"),
  name: text(),
  state: { type: "string", enum: ["unverified", "draft", "live", "paused", "held"] },
  notice: text("What needs the attention of the owner"),
  updatedAt: time(),
};

const schemas: Record<string, Schema> = {
  Error: object({ error: object({ code: text("Stays the same, for programs"), message: text("For people") }) }),
  OAuthError: object({ error: text(), error_description: text() }),
  Quote: { ...schemaOf(quoteSchema), description: "A price that the seller signed. Amounts are in the smallest unit of the currency." },
  SellerAgent: object({
    domain: text(),
    name: text(),
    card: { ...address, description: "The A2A Agent Card" },
    endpoint: { ...address, description: "The A2A address" },
  }),
  KeyFile: object(
    {
      version: { type: "integer" },
      domain: text(),
      verification: { type: "string", const: "xvois", description: "The seller lets XVOIS publish this key" },
      keys: array(
        object({
          keyId: text(),
          alg: { type: "string", const: "ed25519" },
          publicKey: text("32 bytes as base64url"),
          use: array(text()),
          status: text(),
        }),
      ),
    },
    ["verification"],
  ),
  AgentCard: {
    type: "object",
    description: "An A2A 1.0 Agent Card. See https://a2a-protocol.org.",
    properties: {
      name: text(),
      description: text(),
      version: text(),
      supportedInterfaces: array(object({ url: address, protocolBinding: text(), protocolVersion: text() })),
      skills: array(object({ id: text(), name: text(), description: text(), tags: array(text()), examples: array(text()) }, ["examples"])),
    },
    required: ["name", "description", "version", "supportedInterfaces", "skills"],
  },
  A2aRequest: object({
    jsonrpc: { type: "string", const: "2.0" },
    id: { type: ["string", "integer"] },
    method: { type: "string", enum: ["SendMessage", "GetTask", "CancelTask"] },
    params: { type: "object", description: "For SendMessage: a message with one part, either data with an action or text" },
  }),
  JsonRpcAnswer: object(
    {
      jsonrpc: { type: "string", const: "2.0" },
      id: { type: ["string", "integer", "null"] },
      result: { type: "object" },
      error: object({ code: { type: "integer" }, message: text(), data: {} }, ["data"]),
    },
    ["id", "result", "error"],
  ),
  McpRequest: object(
    {
      jsonrpc: { type: "string", const: "2.0" },
      id: { type: ["string", "integer"] },
      method: { type: "string", examples: ["tools/list", "tools/call"] },
      params: { type: "object" },
    },
    ["id", "params"],
  ),
  Site: object(siteSummary, ["notice"]),
  SiteDetails: object(
    {
      ...siteSummary,
      ownership: object({ status: text(), verifiedAt: time() }),
      pages: array(object({ url: address, title: text(), excerpt: text(), fingerprint: text(), approved: flag() })),
      offers: array(
        object({
          id: text(),
          title: text(),
          price: text("For people, for example USD 19.00 per month"),
          tax: { type: "string", enum: ["included", "excluded", "unknown"] },
          sourceUrl: address,
          quote: text("The text on the page that the price was read from"),
          fingerprint: text(),
          approvable: flag("False when the price depends on something and cannot be approved as one number"),
          approved: flag(),
        }),
      ),
      statements: {
        ...array(object({ kind: { type: "string", enum: ["fact", "tax", "fee", "price", "link"] } })),
        description: "What the owner added. An amount is in the smallest unit of its currency.",
      },
      readAt: time("When the website was last read"),
      approvedUntil: time(),
      links: object({ page: text(), a2a: text(), card: text(), keys: text() }),
    },
    ["notice", "ownership", "approvedUntil"],
  ),
};

const responses = {
  BadRequest: answer("The request does not have the expected fields.", ref("Error")),
  Unauthorized: {
    ...answer("The token is missing or not valid here. The header says where to get one.", ref("Error")),
    headers: { "WWW-Authenticate": { schema: { type: "string" } } },
  },
  Forbidden: answer("The token does not have this right, or not for this website.", ref("Error")),
  NotFound: answer("There is nothing with this name.", ref("Error")),
  Conflict: answer("The price is not valid any more. Ask again.", ref("Error")),
  TooLarge: answer("The request is too large.", ref("Error")),
  WrongType: answer("Send the request as application/json.", ref("Error")),
  NotPossible: answer("The request is clear, but it cannot be done. The message says why.", ref("Error")),
  TooMany: {
    ...answer("Too many requests.", ref("Error")),
    headers: { "Retry-After": { description: "Seconds to wait", schema: { type: "integer" } } },
  },
  Failed: answer("Something went wrong at XVOIS.", ref("Error")),
};

const SITE_ACTIONS = {
  "": { method: "get", id: "getSite", summary: "Look at a website", scope: "sites:read" },
  "/refresh": { method: "post", id: "refreshSite", summary: "Read a website again", scope: "sites:refresh" },
  "/pause": { method: "post", id: "pauseSite", summary: "Take the agent of a website offline", scope: "sites:pause" },
} as const satisfies Record<string, { method: "get" | "post"; id: string; summary: string; scope: AgentScope }>;

const SITE_NOTES: Record<keyof typeof SITE_ACTIONS, string> = {
  "": "Shows what was read, what the owner approved and until when.",
  "/refresh": "Content that changed loses its approval until the owner approves it again. Six times an hour for each website.",
  "/pause": "Works at once. Only the owner can put it back online.",
};

export function openApi(publicUrl: string) {
  const { origin } = new URL(publicUrl);
  const a2aHeader = { name: "A2A-Version", in: "header", required: true, schema: { type: "string", const: "1.0" } };
  const a2a = (operationId: string, summary: string, data: object, parameters: object[] = []) => ({
    operationId,
    summary,
    description: "A2A 1.0 over JSON-RPC. Problems inside the protocol come as an error in the answer, with status 200.",
    tags: ["Agents"],
    parameters: [...parameters, a2aHeader],
    requestBody: {
      required: true,
      content: json(ref("A2aRequest"), {
        jsonrpc: "2.0",
        id: 1,
        method: "SendMessage",
        params: { message: { messageId: "m-1", role: "ROLE_USER", parts: [{ data }] } },
      }),
    },
    responses: {
      200: answer("The answer, or an error of the protocol.", ref("JsonRpcAnswer")),
      204: { description: "The request had no id, so there is no answer." },
      ...(parameters.length > 0 ? { 404: problem("NotFound") } : {}),
      413: problem("TooLarge"),
      415: answer("Send the request as application/json.", ref("JsonRpcAnswer")),
      429: problem("TooMany"),
    },
  });
  const mcp = (operationId: string, summary: string, description: string, signedIn: boolean) => ({
    operationId,
    summary,
    description: `${description} Streamable HTTP without sessions. Use an MCP client.`,
    tags: ["MCP"],
    ...(signedIn ? { security: [{ oauth: ["sites:read"] }] } : {}),
    requestBody: { required: true, content: json(ref("McpRequest")) },
    responses: {
      200: answer("The answer.", ref("JsonRpcAnswer")),
      202: { description: "A notification came in." },
      400: answer("The message or its headers are not right.", ref("JsonRpcAnswer")),
      ...(signedIn ? { 401: problem("Unauthorized"), 403: problem("Forbidden") } : {}),
      413: answer("The message is too large.", ref("JsonRpcAnswer")),
      429: problem("TooMany"),
    },
  });
  const read = (operationId: string, summary: string, schema: Schema, options: { parameters?: object[] } = {}) => ({
    get: {
      operationId,
      summary,
      tags: ["Agents"],
      ...options,
      responses: {
        200: answer("Found.", schema),
        ...(options.parameters ? { 404: problem("NotFound") } : {}),
        429: problem("TooMany"),
      },
    },
  });
  const site = {
    401: problem("Unauthorized"),
    403: problem("Forbidden"),
    429: problem("TooMany"),
    500: problem("Failed"),
  };

  return {
    openapi: "3.1.1",
    info: {
      title: "XVOIS",
      version: XVOIS_VERSION,
      summary: "Find sellers and get prices that they approved and signed.",
      description:
        "Reading sellers and asking for quotes needs no account and no key. The addresses under /api/v1 act for the owner of a website and need an access token. Amounts are in the smallest unit of the currency. XVOIS takes no payment and places no order.",
    },
    servers: [{ url: origin }],
    externalDocs: { description: "Requests that are ready to run", url: `${origin}/developers` },
    tags: [
      { name: "Agents", description: "The agents of sellers, over A2A 1.0" },
      { name: "Quotes", description: "Signed prices" },
      { name: "MCP", description: "The same as tools for assistants" },
      { name: "Websites", description: "For the owner of a website, with an access token" },
      { name: "Service", description: "The state of XVOIS" },
    ],
    // Nothing is needed, unless an operation says so.
    security: [],
    paths: {
      "/agents": read("listAgents", "List the live agents", object({ agents: array(ref("SellerAgent")) })),
      "/agents/{domain}/agent-card.json": read("getAgentCard", "Get the Agent Card of a seller", ref("AgentCard"), {
        parameters: [domain],
      }),
      "/agents/{domain}/keys.json": read("getSellerKeys", "Get the public keys of a seller", ref("KeyFile"), { parameters: [domain] }),
      "/agents/{domain}/a2a": { post: a2a("askSeller", "Ask the agent of one seller", { action: "search_offers" }, [domain]) },
      "/a2a": {
        post: a2a("askXvois", "Ask for the offers of all sellers", { action: "list_offers", seller: "shop.example" }),
      },
      "/api/quotes": {
        post: {
          operationId: "requestQuote",
          summary: "Get a signed quote",
          description: "Signs an approved price for a short time. When taxes or fees are not known, priceBasis is indicative.",
          tags: ["Quotes"],
          requestBody: {
            required: true,
            content: json(schemaOf(quoteBody, "input"), { seller: "shop.example", offerId: "OFFER_ID", request: { quantity: 1 } }),
          },
          responses: {
            200: answer("The signed quote.", object({ quote: ref("Quote") })),
            400: problem("BadRequest"),
            404: problem("NotFound"),
            409: problem("Conflict"),
            413: problem("TooLarge"),
            415: problem("WrongType"),
            422: problem("NotPossible"),
            429: problem("TooMany"),
            500: problem("Failed"),
          },
        },
      },
      "/api/quotes/agree": {
        post: {
          operationId: "agreeToQuote",
          summary: "Record that a buyer agrees to a quote",
          description:
            "The buyer signs a compact token with an Ed25519 key of their own. It holds typ xvois-quote-acceptance, quoteHash, buyerKey and spendingLimit, which is an amount or null. Nothing is ordered and nothing is paid.",
          tags: ["Quotes"],
          requestBody: { required: true, content: json(schemaOf(agreeBody, "input")) },
          responses: {
            200: answer("The receipt, signed by the seller.", object({ agreementId: text(), receipt: text("A compact token") })),
            400: problem("BadRequest"),
            404: problem("NotFound"),
            409: problem("Conflict"),
            413: problem("TooLarge"),
            415: problem("WrongType"),
            422: problem("NotPossible"),
            429: problem("TooMany"),
            500: problem("Failed"),
          },
        },
      },
      "/api/checkout/return": {
        post: {
          operationId: "getCheckoutStatus",
          summary: "Ask a seller whether a checkout is paid",
          description: "Needs the code that the seller gave to the buyer. An error has no body.",
          tags: ["Quotes"],
          requestBody: { required: true, content: json(schemaOf(checkoutStatusInput, "input")) },
          responses: {
            200: answer("What the seller says.", { ...schemaOf(checkoutStatusAnswer), description: "With `seller` as well." }),
            400: { description: "The request does not have the expected fields." },
            404: { description: "The seller or the code is not known." },
            413: { description: "The request is too large." },
            415: { description: "Send the request as application/json." },
            429: { description: "Too many requests.", headers: responses.TooMany.headers },
            502: { description: "The seller did not answer as expected." },
          },
        },
      },
      "/mcp/sellers": {
        post: mcp("mcpSellers", "MCP server for buyers", "Find sellers, ask about prices and get signed quotes. Public.", false),
      },
      "/mcp": {
        post: mcp("mcpSites", "MCP server for owners", "The addresses under /api/v1 as tools. Needs a token for this address.", true),
      },
      "/api/v1/sites": {
        get: {
          operationId: "listSites",
          summary: "List your websites",
          description: SCOPE_TEXT["sites:read"],
          tags: ["Websites"],
          security: [{ oauth: ["sites:read"] }],
          responses: { 200: answer("Those that the token may see.", object({ sites: array(ref("Site")) })), ...site },
        },
      },
      ...Object.fromEntries(
        (Object.keys(SITE_ACTIONS) as Array<keyof typeof SITE_ACTIONS>).map((path) => {
          const { method, id, summary, scope } = SITE_ACTIONS[path];
          const operation = {
            operationId: id,
            summary,
            description: SITE_NOTES[path],
            tags: ["Websites"],
            security: [{ oauth: [scope] }],
            parameters: [domain],
            responses: {
              200: answer("The website as it is now.", ref("SiteDetails")),
              ...site,
              404: problem("NotFound"),
              ...(method === "post" ? { 409: answer("This does not fit the state of the website.", ref("Error")) } : {}),
              ...(path === "/refresh" ? { 422: problem("NotPossible") } : {}),
            },
          };
          return [`/api/v1/sites/{domain}${path}`, { [method]: operation }];
        }),
      ),
      "/api/health": {
        get: {
          operationId: "getHealth",
          summary: "Ask whether XVOIS works",
          tags: ["Service"],
          responses: {
            200: answer("It works.", object({ status: { type: "string", const: "ok" } })),
            503: answer("It does not work right now.", object({ status: { type: "string", const: "unavailable" } })),
          },
        },
      },
    },
    components: {
      schemas,
      responses,
      securitySchemes: {
        oauth: {
          type: "oauth2",
          description: `Send the resource ${origin}/api/v1 or ${origin}/mcp with each token request. A token for one does not work at the other. PKCE with S256 is required.`,
          flows: {
            authorizationCode: {
              authorizationUrl: `${origin}/oauth/authorize`,
              tokenUrl: `${origin}/oauth/token`,
              refreshUrl: `${origin}/oauth/token`,
              scopes: Object.fromEntries(AGENT_SCOPES.map((scope) => [scope, SCOPE_TEXT[scope]])),
            },
            clientCredentials: {
              tokenUrl: `${origin}/oauth/token`,
              scopes: Object.fromEntries(AGENT_SCOPES.map((scope) => [scope, SCOPE_TEXT[scope]])),
            },
          },
        },
      },
    },
  };
}
