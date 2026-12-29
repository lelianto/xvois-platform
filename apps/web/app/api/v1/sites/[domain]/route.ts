import { getAgentApi } from "@/lib/server/agent-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ domain: string }>;
}

export const GET = async (request: Request, { params }: Context): Promise<Response> => getAgentApi().get(request, (await params).domain);
