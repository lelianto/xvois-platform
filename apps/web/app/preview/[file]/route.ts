import { pagePicture } from "@/lib/server/share";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The pictures for links to the pages that are not about one agent, such as `search.png`. */
export const GET = async (_request: Request, { params }: { params: Promise<{ file: string }> }): Promise<Response> =>
  pagePicture((await params).file);
