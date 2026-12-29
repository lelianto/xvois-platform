import { getAuthHttp } from "@/lib/server/auth-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Sends the browser to Google. */
export const GET = (request: Request): Promise<Response> => getAuthHttp().googleStart(request);
