import { getAuthHttp } from "@/lib/server/auth-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The devices that are signed in. */
export const GET = (request: Request): Promise<Response> => getAuthHttp().sessions(request);
