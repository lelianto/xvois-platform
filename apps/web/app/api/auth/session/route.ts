import { getAuthHttp } from "@/lib/server/auth-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Who is signed in, and which ways to sign in the page may offer. */
export const GET = (request: Request): Promise<Response> => getAuthHttp().session(request);
