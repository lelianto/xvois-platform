import { getCommerceHttp } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ domain: string }>;
}

/** A2A 1.0 Agent Card of one seller. The owner can put a copy on the seller's own domain. */
export const GET = async (request: Request, { params }: Context): Promise<Response> =>
  getCommerceHttp().agents.card(request, (await params).domain);
