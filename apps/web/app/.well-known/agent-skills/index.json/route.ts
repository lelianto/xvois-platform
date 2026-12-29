import { dealsOn } from "@/lib/server/deals";
import { publicFile, publicFilePreflight, skillsIndex } from "@/lib/server/discovery";
import { buyerSkill } from "@/lib/server/llms";
import { publicUrlFromEnv } from "@/lib/server/platform";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The skills that agents can load, with a digest of each. */
export const GET = (request: Request): Response =>
  publicFile(request, skillsIndex(buyerSkill({ publicUrl: publicUrlFromEnv(), deals: dealsOn() })), "json");
export const OPTIONS = publicFilePreflight;
