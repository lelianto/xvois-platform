import { publicFile, publicFilePreflight } from "@/lib/server/discovery";
import { llmsTxt } from "@/lib/server/llms";
import { publicUrlFromEnv } from "@/lib/server/platform";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A short map of XVOIS for language models, see llmstxt.org. */
export const GET = (request: Request): Response => publicFile(request, llmsTxt({ publicUrl: publicUrlFromEnv() }), "text");
export const OPTIONS = publicFilePreflight;
