import { getAuthHttp } from "@/lib/server/auth-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Mails a code. The answer is the same for a new and for a known address. */
export const POST = (request: Request): Promise<Response> => getAuthHttp().emailStart(request);
