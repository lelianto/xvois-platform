import { dealRoute } from "@/lib/server/deals";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ domain: string }>;
}

export const PUT = (request: Request, { params }: Context): Promise<Response> =>
  dealRoute(async (http) => http.saveRule(request, (await params).domain));
export const DELETE = (request: Request, { params }: Context): Promise<Response> =>
  dealRoute(async (http) => http.removeRule(request, (await params).domain));
