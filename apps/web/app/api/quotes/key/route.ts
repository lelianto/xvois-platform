import { getCommerceHttp } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The key of one seller for checking its quotes, read from the website of that seller. */
export const GET = (request: Request): Promise<Response> => getCommerceHttp().quoteKey(request);
