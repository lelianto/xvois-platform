import { siteRoute } from "@/lib/server/sites-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ domain: string }>;
}

export const GET = (request: Request, { params }: Context): Promise<Response> =>
  siteRoute(async (http) => http.get(request, (await params).domain));
export const DELETE = (request: Request, { params }: Context): Promise<Response> =>
  siteRoute(async (http) => http.remove(request, (await params).domain));
