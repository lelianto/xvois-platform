import { agentPicture } from "@/lib/server/share";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ domain: string }>;
}

/** The picture for links to one agent, standing still. */
export const GET = async (request: Request, { params }: Context): Promise<Response> => agentPicture(request, (await params).domain, "png");
