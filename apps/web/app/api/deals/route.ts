import { dealRoute } from "@/lib/server/deals";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (request: Request): Promise<Response> => dealRoute((http) => http.open(request));
