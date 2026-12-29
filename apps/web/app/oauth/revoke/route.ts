import { getOauthHttp, oauthPreflight } from "@/lib/server/oauth-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** RFC 7009. */
export const POST = (request: Request): Promise<Response> => getOauthHttp().revoke(request);
export const OPTIONS = oauthPreflight;
