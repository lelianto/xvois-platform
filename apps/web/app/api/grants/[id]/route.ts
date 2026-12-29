import { getOauthHttp } from "@/lib/server/oauth-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ id: string }>;
}

export const DELETE = async (request: Request, { params }: Context): Promise<Response> =>
  getOauthHttp().grants.revoke(request, (await params).id);
