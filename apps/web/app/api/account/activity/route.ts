import { getAuthHttp } from "@/lib/server/auth-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** What happened in the account, newest first. */
export const GET = (request: Request): Promise<Response> => getAuthHttp().activity(request);
