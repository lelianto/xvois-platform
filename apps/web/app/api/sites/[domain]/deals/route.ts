import { dealRoute } from "@/lib/server/deals";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ domain: string }>;
}

export const GET = (request: Request, { params }: Context): Promise<Response> =>
  dealRoute(async (http) => http.list(request, (await params).domain));
