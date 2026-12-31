import { getCommerceHttp } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ domain: string }>;
}

/** Public JWK Set that the owner can download and publish on the seller's website. */
export const GET = async (request: Request, { params }: Context): Promise<Response> =>
  getCommerceHttp().agents.keys(request, (await params).domain);
