import { getAuthHttp } from "@/lib/server/auth-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Signs in with a passkey, or confirms the person who is signed in. */
export const POST = (request: Request): Promise<Response> => getAuthHttp().passkeyVerify(request);
