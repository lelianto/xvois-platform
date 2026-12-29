import { getAuthHttp } from "@/lib/server/auth-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Google sends the browser back to here. */
export const GET = (request: Request): Promise<Response> => getAuthHttp().googleCallback(request);
