import { getCommerceHttp, preflight } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Checks the buyer's signature on a quote and returns the seller's receipt. Nothing is ordered or charged. */
export const POST = (request: Request): Promise<Response> => getCommerceHttp().agree(request);
export const OPTIONS = preflight;
