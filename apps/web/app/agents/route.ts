import { getCommerceHttp } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Every seller agent that is live now. */
export const GET = (request: Request): Promise<Response> => getCommerceHttp().agents.list(request);
