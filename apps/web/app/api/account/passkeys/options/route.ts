import { getAuthHttp } from "@/lib/server/auth-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A new challenge for adding a passkey. */
export const POST = (request: Request): Promise<Response> => getAuthHttp().addPasskeyOptions(request);
