import { BudgetLedger, budgetConfigFromEnv, type SpendLedger } from "./budget.js";
import type { AiProvider } from "./contracts.js";
import { createGeminiProvider } from "./gemini.js";
import { createDeepSeekProvider, createOpenAiCompatibleProvider, type ProviderFetchImpl } from "./openai-compatible.js";

export type LlmProviderName = "gemini" | "deepseek" | "openai-compatible";

const SUPPORTED_PROVIDERS: ReadonlyArray<LlmProviderName> = ["gemini", "deepseek", "openai-compatible"];

export interface CreateProviderFromEnvOptions {
  env?: NodeJS.ProcessEnv;
  ledger?: SpendLedger;
  /** Highest-priority model override (for example from a CLI --model flag). */
  model?: string;
  fetchImpl?: ProviderFetchImpl;
}

function readEnv(env: NodeJS.ProcessEnv, name: string): string {
  return env[name]?.trim() ?? "";
}

function isProviderName(value: string): value is LlmProviderName {
  return (SUPPORTED_PROVIDERS as ReadonlyArray<string>).includes(value);
}

/**
 * Builds the configured model provider from environment variables.
 * Selection order: XVOIS_LLM_PROVIDER, then DEEPSEEK_API_KEY, then
 * GOOGLE_AI_STUDIO_API_KEY, then XVOIS_LLM_BASE_URL with an OpenAI-compatible key.
 * Returns undefined when no usable provider/key is configured.
 */
export function createProviderFromEnv(options: CreateProviderFromEnvOptions = {}): AiProvider | undefined {
  const env = options.env ?? process.env;
  const ledger = options.ledger ?? new BudgetLedger(budgetConfigFromEnv(env));
  const explicit = readEnv(env, "XVOIS_LLM_PROVIDER").toLowerCase();

  let providerName: LlmProviderName | undefined;
  if (explicit) {
    if (!isProviderName(explicit)) return undefined;
    providerName = explicit;
  } else if (readEnv(env, "DEEPSEEK_API_KEY")) {
    providerName = "deepseek";
  } else if (readEnv(env, "GOOGLE_AI_STUDIO_API_KEY")) {
    providerName = "gemini";
  } else if (readEnv(env, "XVOIS_LLM_BASE_URL") && (readEnv(env, "XVOIS_LLM_API_KEY") || readEnv(env, "OPENAI_API_KEY"))) {
    providerName = "openai-compatible";
  }
  if (!providerName) return undefined;

  const genericKey = readEnv(env, "XVOIS_LLM_API_KEY");
  const modelOverride = options.model?.trim() || readEnv(env, "XVOIS_LLM_MODEL");

  if (providerName === "gemini") {
    const apiKey = genericKey || readEnv(env, "GOOGLE_AI_STUDIO_API_KEY");
    if (!apiKey) return undefined;
    const model = modelOverride || readEnv(env, "GEMINI_MODEL") || undefined;
    return createGeminiProvider({ apiKey, ...(model ? { model } : {}), ledger });
  }

  if (providerName === "deepseek") {
    const apiKey = genericKey || readEnv(env, "DEEPSEEK_API_KEY");
    if (!apiKey) return undefined;
    const model = modelOverride || readEnv(env, "DEEPSEEK_MODEL") || undefined;
    const baseUrl = readEnv(env, "XVOIS_LLM_BASE_URL") || undefined;
    return createDeepSeekProvider({
      apiKey,
      ...(model ? { model } : {}),
      ledger,
      ...(baseUrl ? { baseUrl } : {}),
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
  }

  const apiKey = genericKey || readEnv(env, "OPENAI_API_KEY");
  const baseUrl = readEnv(env, "XVOIS_LLM_BASE_URL");
  if (!apiKey || !baseUrl) return undefined;
  return createOpenAiCompatibleProvider({
    name: "openai-compatible",
    apiKey,
    model: modelOverride || "gpt-4o-mini",
    baseUrl,
    ledger,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
}
