import { siteRoute } from "@/lib/server/sites-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (request: Request): Promise<Response> => siteRoute((http) => http.list(request));
export const POST = (request: Request): Promise<Response> => siteRoute((http) => http.create(request));
