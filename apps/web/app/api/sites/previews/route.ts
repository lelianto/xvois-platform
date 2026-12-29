import { siteRoute } from "@/lib/server/sites-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Reads a public website for anybody, within the limits of `SiteService`. */
export const POST = (request: Request): Promise<Response> => siteRoute((http) => http.preview(request));
