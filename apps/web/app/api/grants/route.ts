import { getOauthHttp } from "@/lib/server/oauth-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (request: Request): Promise<Response> => getOauthHttp().grants.list(request);
