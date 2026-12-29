import { getCommerceHttp, preflight } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ domain: string }>;
}

/** A2A 1.0 endpoint of one seller. Other agents ask here. */
export const POST = async (request: Request, { params }: Context): Promise<Response> =>
  getCommerceHttp().agents.a2a(request, (await params).domain);
export const OPTIONS = preflight;
