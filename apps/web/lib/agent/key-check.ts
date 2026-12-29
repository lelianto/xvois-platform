import { isRecord } from "./network";
import { PROVIDERS, type ProviderId } from "./providers";

/** A free request of each provider that needs a valid key and starts no model. */
const CHECK_PATHS: Record<string, string> = {
  deepseek: "/models",
  gemini: "/v1beta/models?pageSize=1",
  openai: "/v1/models",
  openrouter: "/api/v1/key",
  otari: "/api/v1/models",
};
/** Otari knows these keys only at its EU address, and no other provider has keys like them. */
const EU_KEY = { prefix: "otk_v1_eu_", origin: "https://eu.api.otari.ai" };
const TIMEOUT_MS = 8_000;

/**
 * Asks the provider whether it knows the key, straight from the browser. Returns what is wrong, or null.
 * Only a clear refusal counts. After any other answer the visitor goes on, and the first question shows what is wrong.
 */
export async function refusedKey(provider: ProviderId, apiKey: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const { label, origin } = PROVIDERS[provider];
  const base = apiKey.startsWith(EU_KEY.prefix) ? EU_KEY.origin : origin;
  const headers: Record<string, string> = provider === "gemini" ? { "x-goog-api-key": apiKey } : { authorization: `Bearer ${apiKey}` };
  try {
    const response = await fetchImpl(`${base}${CHECK_PATHS[provider]}`, {
      headers,
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.ok) return null;
    const payload: unknown = await response.json().catch(() => null);
    const detail = isRecord(payload) && isRecord(payload.error) ? String(payload.error.message ?? "") : "";
    // Gemini reports a wrong key as 400. OpenAI refuses this request to a good key that may only talk to models.
    const refused = response.status === 401 ? !/scope|permission/i.test(detail) : /api key not valid/i.test(detail);
    return refused ? `${label} did not accept this key. Check it, then try again.` : null;
  } catch {
    return null;
  }
}
