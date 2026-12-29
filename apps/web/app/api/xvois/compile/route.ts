import { NextResponse } from "next/server";
import { localToolsEnabled } from "@/lib/local-tools";
import { forwardCompileRequest } from "@/lib/studio-proxy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  if (!localToolsEnabled()) return NextResponse.json({ error: "NOT_FOUND", message: "Not found." }, { status: 404 });
  let bodyText: string;
  try {
    bodyText = await request.text();
  } catch {
    return NextResponse.json({ error: "INVALID_REQUEST", message: "Could not read the request body." }, { status: 400 });
  }
  const result = await forwardCompileRequest({
    bodyText,
    studioUrl: process.env.XVOIS_STUDIO_URL ?? "http://127.0.0.1:4173",
  });
  return NextResponse.json(result.payload, { status: result.status });
}
