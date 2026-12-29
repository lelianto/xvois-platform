import { searchRoute } from "@/lib/server/seller-search";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Reads the public prices of one website, within the limits of `Glances`. */
export const POST = (request: Request): Promise<Response> => searchRoute((http) => http.website(request));
