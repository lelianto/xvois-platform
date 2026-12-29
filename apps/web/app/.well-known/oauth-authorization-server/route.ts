import { authorizationServerMetadata, metadataResponse, oauthPreflight } from "@/lib/server/oauth-http";
import { publicUrlFromEnv } from "@/lib/server/platform";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (): Response => metadataResponse(authorizationServerMetadata(publicUrlFromEnv()));
export const OPTIONS = oauthPreflight;
