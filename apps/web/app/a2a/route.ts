import { getCommerceHttp, preflight } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A2A 1.0 endpoint for other agents. */
export const POST = (request: Request): Promise<Response> => getCommerceHttp().a2a(request);
export const OPTIONS = preflight;
