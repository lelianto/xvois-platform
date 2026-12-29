import { XvoisError, redactText } from "@xvois/shared";
import type { z } from "zod";
import { estimateCostUsd, MODEL_REGISTRY, type AiProvider, type StructuredRequest, type StructuredResult } from "./contracts.js";
import type { SpendLedger } from "./budget.js";

interface GenAiResponse {
  text?: string;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
}

interface GenAiClient {
  models: {
    generateContent(input: { model: string; contents: string; config: Record<string, unknown> }): Promise<GenAiResponse>;
  };
}

export interface GeminiProviderOptions {
  apiKey: string;
  model?: string;
  ledger: SpendLedger;
}

const DEFAULT_MODEL = "gemini-3.8-flash";
const ESTIMATED_INPUT_TOKENS = 2000;
const DEFAULT_MAX_OUTPUT_TOKENS = 800;
/** Gemini 3 always thinks, and thinking counts towards maxOutputTokens. Without room for it, answers are cut off. */
const THINKING_TOKEN_ALLOWANCE = 1200;

/**
 * Gemini adapter using the official Google GenAI SDK. Loaded lazily so the
 * compiler and tests work without an API key or the SDK installed.
 */
export function createGeminiProvider(options: GeminiProviderOptions): AiProvider {
  const model = options.model ?? DEFAULT_MODEL;
  if (!options.apiKey) {
    throw new XvoisError("CONFIG_ERROR", "GOOGLE_AI_STUDIO_API_KEY is not set.");
  }

  async function loadClient(): Promise<GenAiClient> {
    const moduleName = "@google/genai";
    const sdk = (await import(/* webpackIgnore: true */ moduleName)) as { GoogleGenAI: new (config: { apiKey: string }) => GenAiClient };
    return new sdk.GoogleGenAI({ apiKey: options.apiKey });
  }

  return {
    name: "gemini",
    model,
    async generateStructured<T>(request: StructuredRequest, schema: z.ZodType<T>): Promise<StructuredResult<T>> {
      const maxOutputTokens = (request.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS) + THINKING_TOKEN_ALLOWANCE;
      const thinkingLevel = MODEL_REGISTRY[model]?.thinkingLevel;
      const estimatedCost = estimateCostUsd(model, { inputTokens: ESTIMATED_INPUT_TOKENS, outputTokens: maxOutputTokens });
      const reservation = await options.ledger.reserve(estimatedCost);

      let response: GenAiResponse;
      try {
        // It may have been cancelled while the budget was reserved.
        request.signal?.throwIfAborted();
        const client = await loadClient();
        response = await client.models.generateContent({
          model,
          contents: `${request.system}\n\n${request.prompt}`,
          config: {
            responseMimeType: "application/json",
            maxOutputTokens,
            ...(thinkingLevel ? { thinkingConfig: { thinkingLevel } } : {}),
            ...(request.signal ? { abortSignal: request.signal } : {}),
          },
        });
      } catch (error) {
        await options.ledger.releaseReservation(reservation.reservationId);
        if (error instanceof XvoisError) throw error;
        throw new XvoisError("AI_PROVIDER_ERROR", redactText(error instanceof Error ? error.message : "Gemini request failed."));
      }

      const usage = {
        inputTokens: response.usageMetadata?.promptTokenCount ?? ESTIMATED_INPUT_TOKENS,
        // Thinking tokens are reported apart but billed as output.
        outputTokens: (response.usageMetadata?.candidatesTokenCount ?? 0) + (response.usageMetadata?.thoughtsTokenCount ?? 0),
      };
      await options.ledger.settleReservation(reservation.reservationId, {
        model,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        costUsd: estimateCostUsd(model, usage),
      });

      let parsed: unknown;
      try {
        parsed = JSON.parse(response.text ?? "");
      } catch {
        throw new XvoisError("AI_PROVIDER_ERROR", "Gemini returned non-JSON output.");
      }
      const validated = schema.safeParse(parsed);
      if (!validated.success) {
        throw new XvoisError("AI_PROVIDER_ERROR", "Gemini output did not match the expected schema.");
      }
      return { data: validated.data, usage, model };
    },
  };
}
