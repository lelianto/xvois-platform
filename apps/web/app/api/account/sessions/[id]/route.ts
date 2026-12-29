import { getAuthHttp } from "@/lib/server/auth-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ id: string }>;
}

/** Ends one session, or with `others` all but this one. */
export const DELETE = async (request: Request, { params }: Context): Promise<Response> =>
  getAuthHttp().endSession(request, (await params).id);
