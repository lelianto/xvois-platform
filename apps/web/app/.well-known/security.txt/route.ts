import { publicFile, publicFilePreflight, securityTxt } from "@/lib/server/discovery";
import { publicUrlFromEnv } from "@/lib/server/platform";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** RFC 9116: where to report a security problem. */
export const GET = (request: Request): Response => publicFile(request, securityTxt(publicUrlFromEnv()), "text");
export const OPTIONS = publicFilePreflight;
