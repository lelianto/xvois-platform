import { XVOIS_VERSION } from "@xvois/shared";
import { z } from "zod";
import { readBody } from "./body";

/** MCP over streamable HTTP without sessions, for every MCP server of XVOIS. Who may call and what the tools do is decided outside. */

/** Revision 2026-07-28 has no handshake: every request says its version, in the header and in the body. */
const MCP_VERSION = "2026-07-28";
const OLDER_VERSIONS = ["2025-11-25", "2025-06-18"];
export const MCP_VERSIONS: readonly string[] = [MCP_VERSION, ...OLDER_VERSIONS];

/** The same names stand in the Server Cards, so a client recognizes the server that it read about. */
export const MCP_SERVERS = {
  sites: {
    name: "com.xvois/sites",
    path: "/mcp",
    title: "XVOIS: your websites",
    description: "Read, refresh or pause the seller agents of your own websites. Needs sign-in at XVOIS.",
  },
  sellers: {
    name: "com.xvois/sellers",
    path: "/mcp/sellers",
    title: "XVOIS: sellers",
    description: "Find sellers, ask about approved prices and get signed quotes. No account and no key.",
  },
} as const;
export type McpServerName = keyof typeof MCP_SERVERS;

const VERSION_HEADER = "MCP-Protocol-Version";
const VERSION_FIELD = "io.modelcontextprotocol/protocolVersion";
const CAPABILITIES_FIELD = "io.modelcontextprotocol/clientCapabilities";
const SERVER_FIELD = "io.modelcontextprotocol/serverInfo";
/** What a page needs to be allowed to send. */
export const MCP_REQUEST_HEADERS = `Accept, Content-Type, ${VERSION_HEADER}, Mcp-Method, Mcp-Name`;

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;
export const INTERNAL_ERROR = -32603;
const HEADER_MISMATCH = -32020;
const UNSUPPORTED_VERSION = -32022;

const HEADERS = { "Cache-Control": "no-store" };

export type RpcId = string | number;

export interface McpToolCall {
  id: RpcId;
  name: unknown;
  /** As they came. Each tool checks its own. */
  args: unknown;
  /** Answers with the result of the tool, in the form of the revision that the client speaks. */
  finish(result: Record<string, unknown>): Response;
  /** Tells the model what went wrong, so that it can correct the call. */
  fail(text: string): Response;
}

export interface McpServerOptions {
  server: McpServerName;
  instructions: string;
  tools: readonly object[];
  call(call: McpToolCall): Promise<Response>;
}

const messageShape = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** A name that does not fit into a header comes as `=?base64?...?=`. */
function plainHeader(value: string | null): string | undefined {
  const encoded = /^=\?base64\?([A-Za-z0-9+/]*=*)\?=$/.exec(value ?? "")?.[1];
  return encoded === undefined ? (value ?? undefined) : Buffer.from(encoded, "base64").toString("utf8");
}

const rpcResult = (id: RpcId, result: object) => Response.json({ jsonrpc: "2.0", id, result }, { headers: HEADERS });

export function rpcError(id: RpcId | undefined, code: number, message: string, status: number, headers = {}, data?: object): Response {
  const error = { code, message, ...(data ? { data } : {}) };
  return Response.json({ jsonrpc: "2.0", ...(id === undefined ? {} : { id }), error }, { status, headers: { ...HEADERS, ...headers } });
}

const unknownVersion = (id: RpcId, requested: string) =>
  rpcError(id, UNSUPPORTED_VERSION, "Unsupported protocol version.", 400, {}, { supported: MCP_VERSIONS, requested });

export async function answerMcp(request: Request, options: McpServerOptions): Promise<Response> {
  const { instructions, tools } = options;
  const { name: serverName, title } = MCP_SERVERS[options.server];
  const serverInfo = { name: serverName, title, version: XVOIS_VERSION };

  const text = await readBody(request);
  if (text === undefined) return rpcError(undefined, INVALID_REQUEST, "The message is too large.", 413);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return rpcError(undefined, PARSE_ERROR, "The message is not valid JSON.", 400);
  }
  const { data: message } = messageShape.safeParse(json);
  if (!message) return rpcError(undefined, INVALID_REQUEST, "Send one JSON-RPC request.", 400);
  const { id, method, params = {} } = message;
  // These servers have no use for any notification, so they only confirm that it came.
  if (id === undefined) return new Response(null, { status: 202, headers: HEADERS });

  const callTool = (complete: (result: Record<string, unknown>) => Record<string, unknown>) => {
    const finish = (result: Record<string, unknown>) => rpcResult(id, complete(result));
    const fail = (problem: string) => finish({ content: [{ type: "text", text: problem }], isError: true });
    return options.call({ id, name: params.name, args: params.arguments, finish, fail });
  };

  const named = request.headers.get(VERSION_HEADER);
  const inBody = isRecord(params._meta) ? params._meta[VERSION_FIELD] : undefined;
  const current = named === MCP_VERSION || inBody !== undefined;
  if (!current) {
    // Clients of an older revision say hello first and then name the version in the header only.
    if (method !== "initialize" && named !== null && !OLDER_VERSIONS.includes(named)) return unknownVersion(id, named);
    switch (method) {
      case "initialize": {
        const { protocolVersion: asked } = params;
        const protocolVersion = OLDER_VERSIONS.find((version) => version === asked) ?? OLDER_VERSIONS[0];
        return rpcResult(id, { protocolVersion, capabilities: { tools: {} }, serverInfo, instructions });
      }
      case "ping":
        return rpcResult(id, {});
      case "tools/list":
        return rpcResult(id, { tools });
      case "tools/call":
        return callTool((result) => result);
      default:
        return rpcError(id, METHOD_NOT_FOUND, "Unknown method.", 200);
    }
  }

  const mismatch = (header: string) => rpcError(id, HEADER_MISMATCH, `The ${header} header does not fit the message.`, 400);
  if (named === null || named !== inBody) return mismatch(VERSION_HEADER);
  if (named !== MCP_VERSION) return unknownVersion(id, named);
  if (request.headers.get("Mcp-Method") !== method) return mismatch("Mcp-Method");
  if (method === "tools/call" && plainHeader(request.headers.get("Mcp-Name")) !== params.name) return mismatch("Mcp-Name");
  if (!isRecord(params._meta) || !isRecord(params._meta[CAPABILITIES_FIELD])) {
    return rpcError(id, INVALID_PARAMS, `Every request needs _meta with ${CAPABILITIES_FIELD}.`, 400);
  }
  const complete = (result: Record<string, unknown>) => ({ resultType: "complete", ...result, _meta: { [SERVER_FIELD]: serverInfo } });
  // The same for everybody, so any cache may keep it.
  const cached = { ttlMs: 3_600_000, cacheScope: "public" };
  switch (method) {
    case "server/discover":
      return rpcResult(id, complete({ supportedVersions: MCP_VERSIONS, capabilities: { tools: {} }, instructions, ...cached }));
    case "tools/list":
      return rpcResult(id, complete({ tools, ...cached }));
    case "tools/call":
      return callTool(complete);
    default:
      return rpcError(id, METHOD_NOT_FOUND, `Unknown method. This server knows the versions ${MCP_VERSIONS.join(", ")}.`, 404);
  }
}
