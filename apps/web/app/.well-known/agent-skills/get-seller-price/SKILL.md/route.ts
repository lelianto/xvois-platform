import { dealsOn } from "@/lib/server/deals";
import { publicFile, publicFilePreflight } from "@/lib/server/discovery";
import { buyerSkill } from "@/lib/server/llms";
import { publicUrlFromEnv } from "@/lib/server/platform";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** How an agent gets a price from a seller, step by step. */
export const GET = (request: Request): Response =>
  publicFile(request, buyerSkill({ publicUrl: publicUrlFromEnv(), deals: dealsOn() }), "markdown");
export const OPTIONS = publicFilePreflight;
