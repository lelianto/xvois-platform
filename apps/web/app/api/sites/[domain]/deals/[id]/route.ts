import { dealRoute } from "@/lib/server/deals";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ domain: string; id: string }>;
}

export const POST = (request: Request, { params }: Context): Promise<Response> =>
  dealRoute(async (http) => {
    const { domain, id } = await params;
    return http.decide(request, domain, id);
  });
