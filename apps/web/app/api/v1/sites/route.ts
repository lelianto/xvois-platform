import { getAgentApi } from "@/lib/server/agent-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (request: Request): Promise<Response> => getAgentApi().list(request);
