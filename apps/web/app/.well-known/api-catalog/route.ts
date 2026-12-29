import { API_CATALOG_LINK, apiCatalog, publicFile, publicFilePreflight } from "@/lib/server/discovery";
import { publicUrlFromEnv } from "@/lib/server/platform";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** RFC 9727: the APIs of XVOIS, with their descriptions. */
export const GET = (request: Request): Response =>
  publicFile(request, apiCatalog(publicUrlFromEnv()), "apiCatalog", { headers: { Link: API_CATALOG_LINK } });
export const OPTIONS = publicFilePreflight;
