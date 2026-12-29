import { getAuthHttp } from "@/lib/server/auth-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ id: string }>;
}

/** Removes one passkey. */
export const DELETE = async (request: Request, { params }: Context): Promise<Response> =>
  getAuthHttp().removePasskey(request, (await params).id);
