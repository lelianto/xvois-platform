import { getOauthHttp } from "@/lib/server/oauth-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (request: Request): Promise<Response> => getOauthHttp().grants.addAgent(request);
