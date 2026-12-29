import { getOperationHttp } from "@/lib/server/sites-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Called by the scheduler with `XVOIS_JOB_TOKEN`. */
export const POST = (request: Request): Promise<Response> => getOperationHttp().daily(request);
