import { getOperationHttp } from "@/lib/server/sites-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ domain: string }>;
}

/** Called by the operator with `XVOIS_OPERATOR_TOKEN`. */
export const POST = async (request: Request, { params }: Context): Promise<Response> =>
  getOperationHttp().decide(request, (await params).domain);
