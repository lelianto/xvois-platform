import { dealRoute } from "@/lib/server/deals";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ token: string }>;
}

export const GET = (request: Request, { params }: Context): Promise<Response> =>
  dealRoute(async (http) => http.read(request, (await params).token));
export const POST = (request: Request, { params }: Context): Promise<Response> =>
  dealRoute(async (http) => http.change(request, (await params).token));
