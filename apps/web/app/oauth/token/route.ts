import { getOauthHttp, oauthPreflight } from "@/lib/server/oauth-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** OAuth 2.1 token endpoint. Client programs call it, never a page of XVOIS. */
export const POST = (request: Request): Promise<Response> => getOauthHttp().token(request);
export const OPTIONS = oauthPreflight;
