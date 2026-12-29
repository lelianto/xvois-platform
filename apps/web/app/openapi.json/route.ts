import { publicFile, publicFilePreflight } from "@/lib/server/discovery";
import { openApi } from "@/lib/server/openapi";
import { publicUrlFromEnv } from "@/lib/server/platform";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** OpenAPI 3.1 of everything that programs may call. */
export const GET = (request: Request): Response => publicFile(request, openApi(publicUrlFromEnv()), "json");
export const OPTIONS = publicFilePreflight;
