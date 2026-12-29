import { siteRoute } from "@/lib/server/sites-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ domain: string }>;
}

/** Turns the automatic updates of the website data on or off. */
export const PUT = (request: Request, { params }: Context): Promise<Response> =>
  siteRoute(async (http) => http.updates(request, (await params).domain));
