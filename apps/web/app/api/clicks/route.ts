import { siteRoute } from "@/lib/server/sites-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A page says that somebody opened a buy link. */
export const POST = (request: Request): Promise<Response> => siteRoute((http) => http.click(request));
