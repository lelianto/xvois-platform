import { searchRoute } from "@/lib/server/seller-search";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Finds agents for a need, and websites that have not joined. An address leads to its agent or to the website. */
export const POST = (request: Request): Promise<Response> => searchRoute((http) => http.search(request));
