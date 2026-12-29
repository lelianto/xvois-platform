import { getAuthHttp } from "@/lib/server/auth-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Deletes the account and everything that belongs to it. */
export const DELETE = (request: Request): Promise<Response> => getAuthHttp().deleteAccount(request);
