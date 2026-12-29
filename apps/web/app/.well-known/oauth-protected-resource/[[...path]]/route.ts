import { oauthPreflight, protectedResourceMetadata } from "@/lib/server/oauth-http";
import { publicUrlFromEnv } from "@/lib/server/platform";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ path?: string[] }>;
}

export const GET = async (_request: Request, { params }: Context): Promise<Response> =>
  protectedResourceMetadata(publicUrlFromEnv(), (await params).path);
export const OPTIONS = oauthPreflight;
