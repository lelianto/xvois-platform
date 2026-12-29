import { siteRoute } from "@/lib/server/sites-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

interface Context {
  params: Promise<{ domain: string }>;
}

export const GET = (request: Request, { params }: Context): Promise<Response> =>
  siteRoute(async (http) => http.picture(request, (await params).domain));
