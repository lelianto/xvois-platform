import { readBody } from "@/lib/server/body";
import { getSellerAgents } from "@/lib/server/http";
import { offerComparisonPilot } from "@/lib/offer-comparison-pilot";
import { comparisonRequest, createOfferComparison } from "@/lib/server/offer-comparison";
import { clientAddress, createRateLimit } from "@/lib/server/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const limit = createRateLimit({ perClient: 8, total: 120, windowMs: 60_000 });
const headers = { "Cache-Control": "no-store" };

export async function POST(request: Request): Promise<Response> {
  const pilot = offerComparisonPilot(process.env.XVOIS_OFFER_COMPARISON_PILOT);
  if (!pilot) return Response.json({ error: "Offer comparison is unavailable." }, { status: 404, headers });

  const wait = limit(clientAddress(request.headers));
  if (wait) {
    return Response.json({ error: "Try again shortly." }, { status: 429, headers: { ...headers, "Retry-After": String(wait) } });
  }
  if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? "")) {
    return Response.json({ error: "Send the request as application/json." }, { status: 415, headers });
  }

  const raw = await readBody(request, 1024);
  if (raw === undefined) return Response.json({ error: "The request is too large." }, { status: 413, headers });
  let fields: unknown;
  try {
    fields = JSON.parse(raw);
  } catch {
    return Response.json({ error: "Send valid JSON." }, { status: 400, headers });
  }
  const input = comparisonRequest.safeParse(fields);
  if (!input.success) {
    return Response.json({ error: "Check the number of emails, billing period, currency, and maximum total." }, { status: 400, headers });
  }
  const compare = createOfferComparison({ pilot, agents: getSellerAgents() });
  return Response.json(await compare(input.data), { headers });
}
