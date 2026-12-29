import { publicFile, publicFilePreflight, serverCard } from "@/lib/server/discovery";
import { publicUrlFromEnv } from "@/lib/server/platform";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** What the MCP server for owners is and where, before a client connects. */
export const GET = (request: Request): Response => publicFile(request, serverCard(publicUrlFromEnv(), "sites"), "serverCard");
export const OPTIONS = publicFilePreflight;
