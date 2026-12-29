import { publicFile, publicFilePreflight, serverCard } from "@/lib/server/discovery";
import { publicUrlFromEnv } from "@/lib/server/platform";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The card of the public MCP server, for tools that look here instead of in the AI catalog. */
export const GET = (request: Request): Response => publicFile(request, serverCard(publicUrlFromEnv(), "sellers"), "serverCard");
export const OPTIONS = publicFilePreflight;
