import { getCommerceHttp } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ domain: string }>;
}

/** Public key of one seller, including the verification policy of a delegated key. */
export const GET = async (request: Request, { params }: Context): Promise<Response> =>
  getCommerceHttp().agents.keys(request, (await params).domain);
