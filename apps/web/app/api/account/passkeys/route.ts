import { getAuthHttp } from "@/lib/server/auth-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The passkeys of the account. */
export const GET = (request: Request): Promise<Response> => getAuthHttp().passkeys(request);
export const POST = (request: Request): Promise<Response> => getAuthHttp().addPasskey(request);
