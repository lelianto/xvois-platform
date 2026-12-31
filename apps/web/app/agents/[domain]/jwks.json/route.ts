import { getCommerceHttp } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A seller's authoritative hosted JWKS exists only while its delegation is active. */
export const GET = async (request: Request, { params }: { params: Promise<{ domain: string }> }): Promise<Response> =>
  getCommerceHttp().agents.keys(request, (await params).domain, true);
