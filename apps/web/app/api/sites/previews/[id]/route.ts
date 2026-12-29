import { siteRoute } from "@/lib/server/sites-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ id: string }>;
}

export const GET = (request: Request, { params }: Context): Promise<Response> =>
  siteRoute(async (http) => http.getPreview(request, (await params).id));
