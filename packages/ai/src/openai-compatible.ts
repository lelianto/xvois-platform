import { z } from "zod";
import { XvoisError, redactText } from "@xvois/shared";
import type { SpendLedger } from "./budget.js";
import { estimateCostUsd, type AiProvider, type StructuredRequest, type StructuredResult } from "./contracts.js";

export interface ProviderFetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export interface ProviderFetchInit {
  method: string;
  headers: Record<string, string>;
  body: string;
  signal?: AbortSignal;
}

export type ProviderFetchImpl = (url: string, init: ProviderFetchInit) => Promise<ProviderFetchResponse>;

export interface OpenAiCompatibleProviderOptions {
  name: string;
  apiKey: string;
  model: string;
  baseUrl: string;
  ledger: SpendLedger;
  fetchImpl?: ProviderFetchImpl;
  /** Sets response_format json_object. Disable for servers that reject it. */
  jsonMode?: boolean;
  /** Provider-specific request fields that are not part of the OpenAI format. */
  extraBody?: Record<string, unknown>;
}

export interface DeepSeekProviderOptions {
  apiKey: string;
  model?: string;
  ledger: SpendLedger;
  fetchImpl?: ProviderFetchImpl;
  baseUrl?: string;
}

const ESTIMATED_INPUT_TOKENS = 2000;
const DEFAULT_MAX_OUTPUT_TOKENS = 800;
const DEFAULT_DEEPSEEK_BASE_URL = "https://api.deepseek.com";
const DEFAULT_DEEPSEEK_MODEL = "deepseek-flash";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function chatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, "");
  if (/\/chat\/completions$/.test(trimmed)) return trimmed;
  return `${trimmed}/chat/completions`;
}

function jsonSchemaInstruction(schema: z.ZodType): string {
  try {
    const jsonSchema = (z as unknown as { toJSONSchema?: (value: z.ZodType) => unknown }).toJSONSchema;
    if (typeof jsonSchema === "function") {
      return `\n\nReturn a single JSON object that matches this JSON Schema:\n${JSON.stringify(jsonSchema(schema))}`;
    }
  } catch {
    // Fall back to the generic instruction below.
  }
  return "\n\nReturn a single JSON object.";
}

function providerErrorMessage(payload: unknown, status: number): string {
  if (isRecord(payload)) {
    if (isRecord(payload.error) && typeof payload.error.message === "string") return payload.error.message;
    if (typeof payload.error === "string") return payload.error;
    if (typeof payload.message === "string") return payload.message;
  }
  return `Provider returned HTTP ${status}.`;
}

function defaultFetch(url: string, init: ProviderFetchInit): Promise<ProviderFetchResponse> {
  return globalThis.fetch(url, init) as unknown as Promise<ProviderFetchResponse>;
}

/**
 * Generic OpenAI-compatible Chat Completions provider (DeepSeek, local servers,
 * and hosted OpenAI-compatible APIs). Structured output is requested as a JSON
 * object and always re-validated with the caller's Zod schema.
 */
export function createOpenAiCompatibleProvider(options: OpenAiCompatibleProviderOptions): AiProvider {
  if (!options.apiKey) throw new XvoisError("CONFIG_ERROR", `${options.name} API key is not set.`);
  if (!options.model) throw new XvoisError("CONFIG_ERROR", `${options.name} model is not set.`);
  const endpoint = chatCompletionsUrl(options.baseUrl);
  const fetchImpl = options.fetchImpl ?? defaultFetch;
  const jsonMode = options.jsonMode !== false;

  return {
    name: options.name,
    model: options.model,
    async generateStructured<T>(request: StructuredRequest, schema: z.ZodType<T>): Promise<StructuredResult<T>> {
      const maxOutputTokens = request.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
      const estimatedCost = estimateCostUsd(options.model, { inputTokens: ESTIMATED_INPUT_TOKENS, outputTokens: maxOutputTokens });
      const reservation = await options.ledger.reserve(estimatedCost);

      let response: ProviderFetchResponse;
      try {
        // It may have been cancelled while the budget was reserved.
        request.signal?.throwIfAborted();
        response = await fetchImpl(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${options.apiKey}` },
          body: JSON.stringify({
            model: options.model,
            messages: [
              { role: "system", content: `${request.system}${jsonSchemaInstruction(schema)}` },
              { role: "user", content: request.prompt },
            ],
            temperature: request.temperature ?? 0,
            max_tokens: maxOutputTokens,
            ...(jsonMode ? { response_format: { type: "json_object" } } : {}),
            stream: false,
            ...options.extraBody,
          }),
          ...(request.signal ? { signal: request.signal } : {}),
        });
      } catch (error) {
        await options.ledger.releaseReservation(reservation.reservationId);
        if (request.signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
          throw new XvoisError("REQUEST_CANCELLED", "Request was cancelled.");
        }
        throw new XvoisError("AI_PROVIDER_ERROR", redactText(error instanceof Error ? error.message : "Model request failed."));
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        payload = undefined;
      }
      if (!response.ok) {
        await options.ledger.releaseReservation(reservation.reservationId);
        throw new XvoisError("AI_PROVIDER_ERROR", redactText(providerErrorMessage(payload, response.status)));
      }

      const record = isRecord(payload) ? payload : {};
      const choices = Array.isArray(record.choices) ? record.choices : [];
      const firstChoice = isRecord(choices[0]) ? choices[0] : undefined;
      const message = firstChoice && isRecord(firstChoice.message) ? firstChoice.message : undefined;
      const content = message && typeof message.content === "string" ? message.content : "";
      const usageRaw = isRecord(record.usage) ? record.usage : {};
      const usage = {
        inputTokens: typeof usageRaw.prompt_tokens === "number" ? usageRaw.prompt_tokens : ESTIMATED_INPUT_TOKENS,
        outputTokens: typeof usageRaw.completion_tokens === "number" ? usageRaw.completion_tokens : 0,
      };
      await options.ledger.settleReservation(reservation.reservationId, {
        model: options.model,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        costUsd: estimateCostUsd(options.model, usage),
      });

      if (!content.trim()) {
        throw new XvoisError("AI_PROVIDER_ERROR", "Model returned an empty response.");
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(content);
      } catch {
        throw new XvoisError("AI_PROVIDER_ERROR", "Model returned non-JSON output.");
      }
      const validated = schema.safeParse(parsed);
      if (!validated.success) {
        throw new XvoisError("AI_PROVIDER_ERROR", "Model output did not match the expected schema.");
      }
      const responseModel = typeof record.model === "string" && record.model.trim() ? record.model : options.model;
      return { data: validated.data, usage, model: responseModel };
    },
  };
}

export function createDeepSeekProvider(options: DeepSeekProviderOptions): AiProvider {
  return createOpenAiCompatibleProvider({
    name: "deepseek",
    apiKey: options.apiKey,
    model: options.model ?? DEFAULT_DEEPSEEK_MODEL,
    baseUrl: options.baseUrl ?? DEFAULT_DEEPSEEK_BASE_URL,
    ledger: options.ledger,
    // DeepSeek thinks by default. Thinking uses up max_tokens and makes the API ignore temperature.
    extraBody: { thinking: { type: "disabled" } },
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
}
