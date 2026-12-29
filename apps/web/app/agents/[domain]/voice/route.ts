import { createNativeVoiceTurn } from "@xvois/ai";
import { z } from "zod";
import { readBody } from "@/lib/server/body";
import { getSellerAgents } from "@/lib/server/http";
import { logError } from "@/lib/server/log";
import { siteLive } from "@/lib/server/live-spend";
import { getPlatform, publicUrlFromEnv } from "@/lib/server/platform";
import { clientAddress, createRateLimit } from "@/lib/server/rate-limit";
import { voiceConfig, VOICE_INPUT_RATE, VOICE_SECONDS } from "@/lib/voice";

export const runtime = "nodejs";

const limit = createRateLimit({ perClient: 6, total: 30, windowMs: 60_000 });
const daily = createRateLimit({ perClient: 60, total: 300, windowMs: 86_400_000 });
const maxAudio = VOICE_INPUT_RATE * VOICE_SECONDS * 2;
const maxString = Math.ceil(maxAudio / 3) * 4;
const payload = z.strictObject({
  audio: z
    .string()
    .min(4)
    .max(maxString)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  offerId: z.string().min(1).max(200).optional(),
});
const headers = { "cache-control": "no-store" };
let active = 0;
let voice: ReturnType<typeof createNativeVoiceTurn> | undefined;

export async function POST(request: Request, { params }: { params: Promise<{ domain: string }> }) {
  const config = voiceConfig(process.env);
  if (!config) return new Response(null, { status: 404, headers });
  const origin = new URL(publicUrlFromEnv()).origin;
  if (request.headers.get("origin") !== origin) return new Response(null, { status: 403, headers });
  if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? "")) return new Response(null, { status: 415, headers });
  const ip = clientAddress(request.headers);
  if (active >= 4 || limit(ip) || daily(ip)) return new Response(null, { status: 429, headers });
  const { domain } = await params;

  let body: unknown;
  try {
    const text = await readBody(request, maxString + 300);
    if (text === undefined) return new Response(null, { status: 413, headers });
    body = JSON.parse(text);
  } catch {
    return new Response(null, { status: 400, headers });
  }
  const parsed = payload.safeParse(body);
  if (!parsed.success) return new Response(null, { status: 400, headers });
  const { audio, offerId } = parsed.data;
  const size = Buffer.byteLength(audio, "base64");
  if (size < 2 || size > maxAudio || size % 2 || audio.length % 4) return new Response(null, { status: 400, headers });
  if (active >= 4) return new Response(null, { status: 429, headers });

  active += 1;
  try {
    const sellers = getSellerAgents();
    const card = await sellers.card(domain);
    if (!card) return new Response(null, { status: 404, headers });
    voice ??= createNativeVoiceTurn(siteLive(process.env, getPlatform().store, config), config.model);
    const result = await voice({
      audio,
      signal: request.signal,
      ask: async (question) => {
        const answer = await sellers.ask(domain, question, offerId);
        if (!answer) throw new Error("Seller is unavailable.");
        return answer;
      },
    });
    return Response.json(result, { headers });
  } catch (error) {
    logError("seller voice failed", error);
    return new Response(null, { status: 502, headers });
  } finally {
    active -= 1;
  }
}
