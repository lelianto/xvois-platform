import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { negotiationRequest } from "@/lib/server/negotiation";
import { negotiationDemo, negotiationDemoEnabled } from "@/lib/server/negotiation-demo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const cookie = "xvois_negotiation_demo";
const endpoint = "/api/demo/negotiation";
const body = z.strictObject({ lane: z.enum(["attack", "honest"]), turn: negotiationRequest });

function allowed(request: NextRequest): boolean {
  const host = request.headers.get("host") ?? "";
  const origin = request.headers.get("origin");
  return (
    negotiationDemoEnabled() &&
    /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/.test(host) &&
    (!origin || origin === `http://${host}` || origin === `https://${host}`)
  );
}

function failure(status: number, message: string) {
  return NextResponse.json({ message }, { status, headers: { "cache-control": "no-store" } });
}

export async function GET(request: NextRequest) {
  if (!allowed(request)) return failure(404, "Demo tidak tersedia.");
  try {
    return NextResponse.json({ publicKey: await negotiationDemo().publicKey }, { headers: { "cache-control": "no-store" } });
  } catch {
    return failure(500, "Kunci publik demo tidak tersedia.");
  }
}

/** Forgets this browser, so the next turn starts as a new buyer. */
export function DELETE(request: NextRequest) {
  if (!allowed(request)) return failure(404, "Demo tidak tersedia.");
  const response = new NextResponse(null, { status: 204, headers: { "cache-control": "no-store" } });
  response.cookies.set(cookie, "", { httpOnly: true, sameSite: "strict", path: endpoint, maxAge: 0 });
  return response;
}

export async function POST(request: NextRequest) {
  if (!allowed(request)) return failure(404, "Demo tidak tersedia.");
  if (!request.headers.get("content-type")?.startsWith("application/json")) return failure(415, "Format permintaan tidak didukung.");
  const data = body.safeParse(await request.json().catch(() => null));
  if (!data.success) return failure(400, "Permintaan simulasi tidak valid.");
  try {
    const demo = negotiationDemo();
    const existing = request.cookies.get(cookie)?.value;
    const buyer = await demo.browser(existing);
    const result = await demo.turn(`${buyer}:${data.data.lane}`, data.data.turn);
    const response = NextResponse.json(result, { headers: { "cache-control": "no-store" } });
    if (existing !== buyer) response.cookies.set(cookie, buyer, { httpOnly: true, sameSite: "strict", path: endpoint, maxAge: 30 * 86400 });
    return response;
  } catch {
    return failure(500, "Simulasi penawaran tidak dapat diproses.");
  }
}
