import { dealsOn } from "@/lib/server/deals";
import { liveSellers, publicFile, publicFilePreflight } from "@/lib/server/discovery";
import { llmsFullTxt } from "@/lib/server/llms";
import { publicUrlFromEnv } from "@/lib/server/platform";
import { getSellers } from "@/lib/server/sellers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The same with the whole guide and the live sellers, for models that cannot follow links. */
export const GET = async (request: Request): Promise<Response> =>
  publicFile(request, llmsFullTxt({ publicUrl: publicUrlFromEnv(), deals: dealsOn(), sellers: await liveSellers(getSellers()) }), "text", {
    maxAge: 300,
  });
export const OPTIONS = publicFilePreflight;
