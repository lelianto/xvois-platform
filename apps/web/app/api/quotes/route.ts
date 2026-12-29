import { getCommerceHttp, preflight } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Signs a quote for one offer of the connected seller. */
export const POST = (request: Request): Promise<Response> => getCommerceHttp().quote(request);
export const OPTIONS = preflight;
