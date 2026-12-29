import { dealRoute } from "@/lib/server/deals";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Works out a price. Nothing is stored. */
export const POST = (request: Request): Promise<Response> => dealRoute((http) => http.price(request));
