import { NextResponse } from "next/server";
import { forwardControlPlaneRequest } from "@/lib/control-plane-proxy";
import { localToolsEnabled } from "@/lib/local-tools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ path?: string[] }>;
}

async function handle(request: Request, context: RouteContext): Promise<NextResponse> {
  if (!localToolsEnabled()) return NextResponse.json({ error: "NOT_FOUND", message: "Not found." }, { status: 404 });
  const { path } = await context.params;
  let bodyText = "";
  if (request.method !== "GET") {
    try {
      bodyText = await request.text();
    } catch {
      return NextResponse.json({ error: "INVALID_REQUEST", message: "Could not read the request body." }, { status: 400 });
    }
  }
  const result = await forwardControlPlaneRequest({
    method: request.method,
    path: (path ?? []).join("/"),
    bodyText,
    token: request.headers.get("x-xvois-workspace-token") ?? "",
    controlPlaneUrl: process.env.XVOIS_CONTROL_PLANE_URL ?? "http://127.0.0.1:4174",
  });
  return NextResponse.json(result.payload, { status: result.status });
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
