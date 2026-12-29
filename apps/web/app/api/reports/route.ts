import { siteRoute } from "@/lib/server/sites-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Anybody may report an agent that pretends to be someone else. */
export const POST = (request: Request): Promise<Response> => siteRoute((http) => http.report(request));
