import { aiCatalog, liveSellers, publicFile, publicFilePreflight } from "@/lib/server/discovery";
import { publicUrlFromEnv } from "@/lib/server/platform";
import { getSellers } from "@/lib/server/sellers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** MCP servers, agents and skills of XVOIS in one list, with the agent of every live seller. */
export const GET = async (request: Request): Promise<Response> =>
  publicFile(request, aiCatalog(publicUrlFromEnv(), await liveSellers(getSellers())), "aiCatalog", { maxAge: 300 });
export const OPTIONS = publicFilePreflight;
