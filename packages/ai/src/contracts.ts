import type { z } from "zod";

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface StructuredRequest {
  system: string;
  prompt: string;
  temperature?: number;
  maxOutputTokens?: number;
  signal?: AbortSignal;
}

export interface StructuredResult<T> {
  data: T;
  usage: TokenUsage;
  model: string;
}

/** Provider contract. Text, structured output, and (later) speech stay behind this interface. */
export interface AiProvider {
  readonly name: string;
  readonly model: string;
  generateStructured<T>(request: StructuredRequest, schema: z.ZodType<T>): Promise<StructuredResult<T>>;
}

export interface ModelInfo {
  id: string;
  inputUsdPerMillion: number;
  outputUsdPerMillion: number;
  task: "extraction" | "reasoning";
  /** Gemini only: set when the model's default thinking level is higher than a short answer needs. */
  thinkingLevel?: "LOW";
}

/**
 * Prices are estimates for budget metering only. Verify current provider pricing separately.
 * Checked on 2026-12-23 in the provider docs. Each entry uses the highest published rate, so the budget
 * stop never fires late: DeepSeek at peak hours without cache hits (off-peak is half), and
 * gemini-3.8-flash at its price from 2027-01-01 (half until then).
 */
export const MODEL_REGISTRY: Record<string, ModelInfo> = {
  "gemini-3.5-flash-lite": { id: "gemini-3.5-flash-lite", inputUsdPerMillion: 0.3, outputUsdPerMillion: 2.5, task: "extraction" },
  "gemini-3.8-flash": {
    id: "gemini-3.8-flash",
    inputUsdPerMillion: 1.5,
    outputUsdPerMillion: 7.5,
    task: "reasoning",
    thinkingLevel: "LOW",
  },
  "deepseek-flash": { id: "deepseek-flash", inputUsdPerMillion: 0.3, outputUsdPerMillion: 1.2, task: "reasoning" },
  "deepseek-v4-pro": { id: "deepseek-v4-pro", inputUsdPerMillion: 1.32, outputUsdPerMillion: 3.96, task: "reasoning" },
};

export function estimateCostUsd(model: string, usage: TokenUsage): number {
  const info = MODEL_REGISTRY[model];
  if (!info) return 0;
  return (usage.inputTokens * info.inputUsdPerMillion + usage.outputTokens * info.outputUsdPerMillion) / 1_000_000;
}

export function selectModelForTask(task: ModelInfo["task"]): ModelInfo {
  const match = Object.values(MODEL_REGISTRY).find((info) => info.task === task);
  return match ?? (MODEL_REGISTRY["gemini-3.8-flash"] as ModelInfo);
}
