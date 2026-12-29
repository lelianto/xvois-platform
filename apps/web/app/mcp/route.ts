import { getAgentApi } from "@/lib/server/agent-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Streamable HTTP without sessions, so there is nothing to GET or DELETE. */
export const POST = (request: Request): Promise<Response> => getAgentApi().mcp(request);
