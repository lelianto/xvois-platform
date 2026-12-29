import { getAuthHttp } from "@/lib/server/auth-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A new challenge for signing in with a passkey. */
export const POST = (request: Request): Promise<Response> => getAuthHttp().passkeyOptions(request);
