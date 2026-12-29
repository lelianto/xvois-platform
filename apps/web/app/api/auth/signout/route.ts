import { getAuthHttp } from "@/lib/server/auth-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Ends the session of this browser. */
export const POST = (request: Request): Promise<Response> => getAuthHttp().signOut(request);
