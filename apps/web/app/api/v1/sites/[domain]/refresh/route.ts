import { getAgentApi } from "@/lib/server/agent-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ domain: string }>;
}

export const POST = async (request: Request, { params }: Context): Promise<Response> =>
  getAgentApi().refresh(request, (await params).domain);
